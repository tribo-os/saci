"""Search Gutenberg metadata and save selected EPUBs in the user's library."""

from base64 import b64encode
from functools import lru_cache
import fcntl
from io import BytesIO
import json
import os
import re
import stat
from typing import Literal
from unicodedata import normalize
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, build_opener
from uuid import uuid4
from zipfile import BadZipFile, ZipFile

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field

LIBRARY = ('Books', 'Gutenberg')
MAX_EPUB = 32 * 1024 * 1024
PAGE_SIZE = 6
COVER_SIZE = 512 * 1024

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
    ascii_text = normalize('NFKD', value.casefold()).encode('ascii', 'ignore').decode()
    return re.findall(r'[a-z0-9]+', ascii_text)


def matches_query(book, query):
    terms = search_words(query)
    content = ' '.join(search_words(' '.join(book.get(key, '') for key in ('title', 'author', 'subject', 'keywords'))))
    subject = TOPIC_NAMES.get(' '.join(terms))
    if subject and any(alias in content for alias, topic in TOPIC_NAMES.items() if topic == subject):
        return True
    return all(term in content for term in terms)


def local_page(books, page, *, source, offline=False):
    last = max(1, (len(books) + PAGE_SIZE - 1) // PAGE_SIZE)
    page = min(page, last)
    start = (page - 1) * PAGE_SIZE
    return dict(books=books[start:start + PAGE_SIZE], page=page, lastPage=last,
                hasNext=page < last, source=source, offline=offline, total=len(books))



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
               mode: Literal['auto', 'title', 'topic'] = 'auto'):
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

        if len(q.strip()) < 2:
            return local_page(list(starter.values()), page, source='starter')

        local_books = {**saved, **starter}
        local_matches = [book for book in local_books.values() if matches_query(book, q)]
        subject = TOPIC_NAMES.get(' '.join(search_words(q)))
        by_topic = mode == 'topic' or (mode == 'auto' and subject is not None)
        params = dict(page=page, copyright='false', mime_type='application/epub+zip')
        if by_topic:
            params['topic'] = subject or q.strip()
        else:
            params['search'] = q.strip()
        try:
            data = json.loads(fetch('https://gutendex.com/books/?' + urlencode(params), 2 * 1024 * 1024, timeout=5))
            books = []
            for item in data['results']:
                book_id = int(item['id'])
                author = '; '.join(person['name'] for person in item['authors'])[:500]
                books.append(starter.get(book_id) or dict(id=book_id, title=item['title'][:500], author=author,
                             language=(item.get('languages') or [''])[0], path=saved.get(book_id, {}).get('path')))
            if not books and local_matches:
                return local_page(local_matches, page, source='local')
            return dict(books=books, page=page, hasNext=bool(data['next']), total=data['count'],
                        source='online', byTopic=by_topic)
        except (OSError, ValueError, KeyError, TypeError) as error:
            if isinstance(error, HTTPError):
                error.close()
            if local_matches:
                return local_page(local_matches, page, source='local', offline=True)
            return local_page(list(starter.values()), page, source='starter', offline=True)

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
