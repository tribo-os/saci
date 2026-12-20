"""Search Gutenberg metadata and save selected EPUBs in the user's library."""

from base64 import b64encode
from contextlib import closing
import csv
import gzip
from functools import lru_cache
import fcntl
from io import BytesIO, TextIOWrapper
import json
import logging
import os
from pathlib import Path
import re
import shutil
import sqlite3
import stat
from tempfile import NamedTemporaryFile
from threading import Lock, Thread
import time
from typing import Literal
from unicodedata import combining, normalize
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, build_opener
from uuid import uuid4
from zipfile import BadZipFile, ZipFile

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field

LIBRARY = ('Books', 'Gutenberg')
MAX_EPUB = 32 * 1024 * 1024
PAGE_SIZE = 6
COVER_SIZE = 512 * 1024
CATALOG_URL = 'https://www.gutenberg.org/cache/epub/feeds/pg_catalog.csv.gz'
CATALOG_MAX_BYTES = 12 * 1024 * 1024
CATALOG_MAX_EXPANDED = 48 * 1024 * 1024
CATALOG_REFRESH = 24 * 60 * 60
CATALOG_RETRY = 60 * 60
CATALOG_FILE = Path.home() / '.local/share/tribo/gutenberg-v2.sqlite3'
CATALOG_SEED = Path(__file__).with_name('gutenberg.sqlite3.gz')
catalog_refresh_lock = Lock()
next_catalog_attempt = 0

TOPIC_NAMES = {
    'math': 'mathematics', 'maths': 'mathematics', 'matematica': 'mathematics', 'mathematics': 'mathematics',
    'fisica': 'physics', 'physics': 'physics', 'quimica': 'chemistry', 'chemistry': 'chemistry',
    'calculo': 'calculus', 'calculus': 'calculus', 'geometria': 'geometry', 'geometry': 'geometry',
    'educacao fisica': 'physical education', 'physical education': 'physical education',
}


# Gutenberg edition IDs, display titles, authors, subjects and edition languages.
STARTER_BOOKS = (
    (11, 'Alice no País das Maravilhas', 'Lewis Carroll', 'Literatura', 'en', "Alice's Adventures in Wonderland"),
    (33283, 'Calculus Made Easy', 'Silvanus P. Thompson', 'Matemática', 'en', 'introdução ao cálculo diferencial integral'),
    (5001, 'Relatividade: a teoria especial e geral', 'Albert Einstein', 'Física', 'en', 'Relativity Special General Theory'),
    (55752, 'Dom Casmurro', 'Machado de Assis', 'Literatura', 'pt', ''),
    (78009, 'A Guide to the History of Physical Education', 'Fred Eugene Leonard', 'Educação física', 'en', 'história do esporte'),
    (97, 'Flatland: A Romance of Many Dimensions', 'Edwin Abbott Abbott', 'Matemática', 'en', 'planolândia geometria'),
    (14474, 'The Chemical History of a Candle', 'Michael Faraday', 'Química', 'en', 'história química de uma vela'),
    (84, 'Frankenstein', 'Mary Shelley', 'Literatura', 'en', ''),
    (1342, 'Orgulho e Preconceito', 'Jane Austen', 'Literatura', 'en', 'Pride and Prejudice'),
    (3333, 'Os Lusíadas', 'Luís de Camões', 'Literatura', 'pt', ''),
    (18220, 'A Cidade e as Serras', 'Eça de Queirós', 'Literatura', 'pt', ''),
    (54829, 'Memórias Póstumas de Brás Cubas', 'Machado de Assis', 'Literatura', 'pt', 'Memorias Posthumas de Braz Cubas'),
)


def search_words(value):
    text = ''.join(char for char in normalize('NFKD', value.casefold()) if not combining(char))
    return re.findall(r'[^\W_]+', text)


def matches_query(book, query):
    terms = search_words(query)
    content = ' '.join(search_words(' '.join(book.get(key, '') for key in ('title', 'author', 'subject', 'keywords'))))
    subject = TOPIC_NAMES.get(' '.join(terms))
    if subject and any(alias in content for alias, topic in TOPIC_NAMES.items() if topic == subject):
        return True
    return all(term in content for term in terms)


def local_page(books, page, *, source):
    last = max(1, (len(books) + PAGE_SIZE - 1) // PAGE_SIZE)
    page = min(page, last)
    start = (page - 1) * PAGE_SIZE
    return dict(books=books[start:start + PAGE_SIZE], page=page, lastPage=last,
                hasNext=page < last, source=source, total=len(books))



class PublicCatalogRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        source = urlsplit(req.full_url)
        target = urlsplit(newurl)
        if target.scheme != 'https' or target.netloc != source.netloc:
            raise URLError('Redirecionamento fora do servidor de livros.')
        return super().redirect_request(req, fp, code, msg, headers, newurl)


class Book(BaseModel):
    id: int = Field(gt=0, le=99999999)
    title: str = Field(min_length=1, max_length=500)
    author: str = Field(default='', max_length=500)


def fetch(url, limit, timeout=12):
    opener = build_opener(PublicCatalogRedirects())
    with opener.open(url, timeout=timeout) as response:
        data = response.read(limit + 1)
    if len(data) > limit:
        raise HTTPException(413, 'A resposta do servidor de livros excedeu o limite.')
    return data


def normalized(value):
    return ' '.join(search_words(value))


def catalog_rows(reader, categories):
    for row in reader:
        book_id = row['Text#'] or ''
        if row['Type'] != 'Text' or not re.fullmatch(r'[1-9][0-9]{0,7}', book_id):
            continue
        title = ' '.join((row['Title'] or '').split())[:500]
        author = (row['Authors'] or '')[:500]
        subject = (row['Subjects'] or '').partition(';')[0][:300]
        language = (row['Language'] or '').partition(';')[0].strip()[:16]
        if not title:
            continue
        shelves = row['Bookshelves'] or ''
        for shelf in shelves.split(';'):
            prefix, separator, name = shelf.strip().partition(': ')
            if separator and prefix.casefold() == 'category' and name:
                categories.add((int(book_id), name))
        yield (int(book_id), title, author, subject, language,
               normalized(title), normalized(title + ' ' + author),
               normalized((row['Subjects'] or '') + ' ' + shelves))


def build_catalog(destination, compressed, timestamp):
    with gzip.GzipFile(fileobj=BytesIO(compressed)) as stream:
        raw = stream.read(CATALOG_MAX_EXPANDED + 1)
    if len(raw) > CATALOG_MAX_EXPANDED:
        raise ValueError('Catálogo do Gutenberg acima do limite.')
    with (TextIOWrapper(BytesIO(raw), encoding='utf-8-sig', newline='') as stream,
          closing(sqlite3.connect(destination)) as connection, connection):
        reader = csv.DictReader(stream)
        fields = {'Text#', 'Type', 'Title', 'Language', 'Authors', 'Subjects', 'Bookshelves'}
        if not fields.issubset(reader.fieldnames or ()):
            raise ValueError('Formato do catálogo do Gutenberg inválido.')
        connection.execute('''
            CREATE TABLE catalog_books (
                id INTEGER PRIMARY KEY, title TEXT, author TEXT, subject TEXT, language TEXT,
                title_terms TEXT, title_author_terms TEXT, topic_terms TEXT)''')
        connection.execute('''
            CREATE TABLE catalog_categories (
                book_id INTEGER NOT NULL, category TEXT NOT NULL, PRIMARY KEY(category,book_id)) WITHOUT ROWID''')
        connection.execute('CREATE TABLE catalog_state (refreshed INT NOT NULL)')
        categories = set()
        connection.executemany('INSERT INTO catalog_books VALUES (?,?,?,?,?,?,?,?)', catalog_rows(reader, categories))
        connection.executemany('INSERT INTO catalog_categories VALUES (?,?)', sorted(categories, key=lambda row: (row[1], row[0])))
        if not categories:
            raise ValueError('O catálogo do Gutenberg veio sem categorias.')
        connection.execute('INSERT INTO catalog_state VALUES (?)', (timestamp,))


def prepare_catalog():
    if CATALOG_FILE.is_file():
        return
    CATALOG_FILE.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=CATALOG_FILE.parent, prefix='.gutenberg-base-') as target:
        with gzip.open(CATALOG_SEED, 'rb') as source:
            shutil.copyfileobj(source, target)
        target.flush()
        try:
            os.link(target.name, CATALOG_FILE, follow_symlinks=False)
        except FileExistsError:
            pass


def refresh_catalog():
    attempt = CATALOG_FILE.with_suffix('.refresh')
    try:
        fd = os.open(attempt, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, 'r+b') as marker:
            fcntl.flock(marker, fcntl.LOCK_EX | fcntl.LOCK_NB)
            last = os.fstat(marker.fileno())
            now = int(time.time())
            if last.st_size and now - last.st_mtime < CATALOG_RETRY:
                return
            marker.write(b'1')
            marker.flush()
            compressed = fetch(CATALOG_URL, CATALOG_MAX_BYTES, timeout=8)
            with NamedTemporaryFile(dir=CATALOG_FILE.parent, prefix='.gutenberg-atualizacao-', delete=False) as stage:
                destination = Path(stage.name)
            try:
                build_catalog(destination, compressed, now)
                os.replace(destination, CATALOG_FILE)
            finally:
                destination.unlink(missing_ok=True)
    except BlockingIOError:
        pass
    except (HTTPException, OSError, ValueError, EOFError, csv.Error, sqlite3.Error) as error:
        if isinstance(error, HTTPError):
            error.close()
        logging.warning('Gutenberg: mantido o índice local após falha de atualização (%s).', error)
    finally:
        catalog_refresh_lock.release()


def schedule_catalog_refresh():
    global next_catalog_attempt
    now = time.monotonic()
    if now < next_catalog_attempt or not catalog_refresh_lock.acquire(blocking=False):
        return
    try:
        next_catalog_attempt = now + CATALOG_RETRY
        Thread(target=refresh_catalog, daemon=True, name='gutenberg-catalog').start()
    except RuntimeError:
        catalog_refresh_lock.release()


def search_catalog(query, page, by_topic, category, categories_only):
    prepare_catalog()
    # The installed index is immutable. Refreshes publish a separate complete file.
    with closing(sqlite3.connect(CATALOG_FILE.as_uri() + '?mode=ro&immutable=1', uri=True)) as connection:
        connection.row_factory = sqlite3.Row
        refreshed = connection.execute('SELECT refreshed FROM catalog_state').fetchone()[0]
        stale = time.time() - refreshed >= CATALOG_REFRESH
        if stale:
            schedule_catalog_refresh()
        if categories_only:
            groups = connection.execute('''
                SELECT category AS name, count(*) AS total FROM catalog_categories
                GROUP BY category ORDER BY category COLLATE NOCASE''')
            return dict(source='categories', categories=[dict(group) for group in groups], stale=stale)
        terms = search_words(query)[:24]
        column = 'topic_terms' if by_topic else 'title_author_terms'
        clauses = [f'instr({column}, ?) > 0' for _ in terms]
        args = list(terms)
        if category:
            clauses.append('id IN (SELECT book_id FROM catalog_categories WHERE category=?)')
            args.append(category)
        if query.strip() and not terms:
            clauses.append('0')
        where = ' WHERE ' + ' AND '.join(clauses) if clauses else ''
        total = connection.execute('SELECT count(*) FROM catalog_books' + where, args).fetchone()[0]
        last = max(1, (total + PAGE_SIZE - 1) // PAGE_SIZE)
        page = min(page, last)
        if terms and not by_topic:
            order = 'instr(title_terms, ?) = 0, length(title), title_terms, id'
            args.append(' '.join(terms))
        else:
            order = 'title_terms, id' if category else 'id'
        books = connection.execute(
            'SELECT id,title,author,subject,language FROM catalog_books' + where +
            f' ORDER BY {order} LIMIT ? OFFSET ?', (*args, PAGE_SIZE, (page - 1) * PAGE_SIZE))
        return dict(books=[dict(book) for book in books], page=page, lastPage=last, hasNext=page < last,
                    source='catalog', total=total, byTopic=by_topic, stale=stale)



def fetch_epub(book_id):
    try:
        base = f'https://www.gutenberg.org/ebooks/{book_id}.'
        try:
            data = fetch(base + 'epub3.images', MAX_EPUB)
        except HTTPError as error:
            if error.code != 404:
                raise
            data = fetch(base + 'epub.images', MAX_EPUB)
        with ZipFile(BytesIO(data)) as archive, archive.open('mimetype') as mimetype:
            if mimetype.read(64) != b'application/epub+zip':
                raise ValueError('Formato de livro inválido.')
        return data
    except (OSError, BadZipFile, KeyError, ValueError, RuntimeError, NotImplementedError) as error:
        raise HTTPException(502, 'Não foi possível baixar o EPUB do Projeto Gutenberg.') from error


def book_path(book_id):
    return '/'.join((*LIBRARY, str(book_id), 'livro.epub'))


def write_once(fd, name, data):
    temp = '.gutenberg-' + uuid4().hex
    try:
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
        with os.fdopen(os.open(temp, flags, 0o600, dir_fd=fd), 'wb') as output:
            output.write(data)
            output.flush()
            os.fsync(output.fileno())
        try:
            os.link(temp, name, src_dir_fd=fd, dst_dir_fd=fd, follow_symlinks=False)
        except FileExistsError:
            pass
    finally:
        try:
            os.unlink(temp, dir_fd=fd)
        except FileNotFoundError:
            pass


def read_regular(fd, name):
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    stream = os.fdopen(os.open(name, flags, dir_fd=fd), 'rb')
    if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
        stream.close()
        raise OSError('Arquivo inválido.')
    return stream


def has_epub(fd):
    try:
        return stat.S_ISREG(os.stat('livro.epub', dir_fd=fd, follow_symlinks=False).st_mode)
    except FileNotFoundError:
        return False


def extract_cover(fd):
    from servidor.miniaturas import render
    try:
        with read_regular(fd, 'capa.jpg') as stream:
            data = stream.read(COVER_SIZE + 1)
        if data.startswith(b'\xff\xd8\xff') and len(data) <= COVER_SIZE:
            return data
    except OSError:
        pass
    try:
        with read_regular(fd, 'livro.epub') as stream:
            data = render(stream, '.epub')
        if len(data) <= COVER_SIZE:
            write_once(fd, 'capa.jpg', data)
            return data
    except (OSError, ValueError, BadZipFile, ImportError, RuntimeError, NotImplementedError):
        pass
    return b''


def complete_book(fd, book_id):
    from servidor.pacotes import atomic
    fcntl.flock(fd, fcntl.LOCK_EX)
    try:
        cover = extract_cover(fd)
        try:
            with read_regular(fd, 'livro.json') as stream:
                meta = json.loads(stream.read(8192))
        except (OSError, ValueError):
            return cover
        if isinstance(meta, dict) and meta.get('file') == 'livro.epub':
            changes = {
                'source': 'Projeto Gutenberg',
                'gutenbergId': book_id,
                'mime': 'application/epub+zip',
                'size': os.stat('livro.epub', dir_fd=fd, follow_symlinks=False).st_size,
            }
            if cover:
                changes['cover'] = 'capa.jpg'
            changed = {key: value for key, value in changes.items() if key not in meta}
            if changed:
                meta.update(changed)
                atomic(fd, 'livro.json', json.dumps(meta, ensure_ascii=False, indent=2).encode())
        return cover
    finally:
        fcntl.flock(fd, fcntl.LOCK_UN)


@lru_cache(maxsize=96)
def remote_cover(book_id):
    from servidor.miniaturas import render
    url = f'https://www.gutenberg.org/cache/epub/{book_id}/pg{book_id}.cover.medium.jpg'
    return render(BytesIO(fetch(url, COVER_SIZE, timeout=2)), '.jpg')


def router_for(directory):
    router = APIRouter()

    def book_folder(book_id):
        return directory([*LIBRARY, str(book_id)])

    def saved_books():
        books = {}
        try:
            with directory(list(LIBRARY)) as fd:
                ids = [int(name) for name in os.listdir(fd) if re.fullmatch(r'[1-9][0-9]{0,7}', name)]
        except HTTPException as error:
            if error.status_code != 404:
                raise
            return books

        for book_id in ids:
            try:
                with book_folder(book_id) as fd:
                    if not has_epub(fd):
                        continue
                    title, author = f'Livro {book_id}', ''
                    try:
                        with read_regular(fd, 'livro.json') as stream:
                            metadata = json.loads(stream.read(8192))
                        title = str(metadata.get('title', title))[:500]
                        author = str(metadata.get('author', ''))[:500]
                    except (OSError, ValueError, AttributeError):
                        pass
                    books[book_id] = dict(id=book_id, title=title, author=author, path=book_path(book_id))
            except HTTPException as error:
                if error.status_code not in (403, 404, 409):
                    raise
        return books

    @router.get('/livros/gutenberg')
    def search(q: str = Query('', max_length=200), page: int = Query(1, ge=1), downloaded: bool = False,
               mode: Literal['auto', 'title', 'topic'] = 'auto', starter_only: bool = False,
               category: str = Query('', max_length=200), categories_only: bool = False):
        saved = saved_books()
        starter = {
            book_id: dict(id=book_id, title=title, author=author, subject=subject, language=language, keywords=keywords,
                          path=saved.get(book_id, {}).get('path'))
            for book_id, title, author, subject, language, keywords in STARTER_BOOKS
        }
        if downloaded:
            copies = [starter.get(book_id, book) for book_id, book in saved.items()]
            matches = sorted((book for book in copies if matches_query(book, q)), key=lambda book: book['title'].casefold())
            return local_page(matches, page, source='downloaded')

        if starter_only:
            return local_page(list(starter.values()), page, source='starter')

        subject = TOPIC_NAMES.get(normalized(q))
        by_topic = mode == 'topic' or (mode == 'auto' and subject is not None)
        result = search_catalog((subject or q) if by_topic else q, page, by_topic, category, categories_only)
        if categories_only:
            return result
        for book in result['books']:
            book['path'] = saved.get(book['id'], {}).get('path')
        return result

    @router.get('/livros/gutenberg/{book_id}/capa')
    def cover(book_id: int, local_only: bool = False):
        if not 0 < book_id <= 99999999:
            raise HTTPException(400, 'Edição inválida.')
        try:
            with book_folder(book_id) as fd:
                if has_epub(fd):
                    data = complete_book(fd, book_id)
                    return {'jpeg': b64encode(data).decode()}
        except HTTPException as error:
            if error.status_code not in (403, 404, 409):
                raise
        if local_only:
            return {'jpeg': ''}
        try:
            data = remote_cover(book_id)
            return {'jpeg': b64encode(data).decode() if len(data) <= COVER_SIZE else ''}
        except (HTTPException, OSError, ValueError, ImportError, RuntimeError) as error:
            if isinstance(error, HTTPError):
                error.close()
            return {'jpeg': ''}

    @router.post('/livros/gutenberg')
    def download(book: Book):
        # Create only the fixed library path and numeric edition directory.
        folders = [*LIBRARY, str(book.id)]
        for index, name in enumerate(folders):
            with directory(folders[:index]) as fd:
                try:
                    os.mkdir(name, 0o700, dir_fd=fd)
                except FileExistsError:
                    pass

        with book_folder(book.id) as fd:
            if has_epub(fd):
                complete_book(fd, book.id)
                return dict(path=book_path(book.id))
        data = fetch_epub(book.id)
        metadata = dict(title=book.title, author=book.author, file='livro.epub')
        with book_folder(book.id) as fd:
            write_once(fd, 'livro.json', json.dumps(metadata, ensure_ascii=False).encode())
            write_once(fd, 'livro.epub', data)
            if not has_epub(fd):
                raise HTTPException(409, 'Já existe um item com esse nome na biblioteca.')
            complete_book(fd, book.id)
        return dict(path=book_path(book.id))

    return router
