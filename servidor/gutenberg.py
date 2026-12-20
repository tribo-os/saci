"""Search Gutenberg metadata and save selected EPUBs in the user's library."""

from io import BytesIO
import json
import os
import re
import stat
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, build_opener
from uuid import uuid4
from zipfile import BadZipFile, ZipFile

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field

LIBRARY = ('Books', 'Gutenberg')
MAX_EPUB = 32 * 1024 * 1024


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


def fetch(url, limit):
    opener = build_opener(PublicCatalogRedirects())
    with opener.open(url, timeout=12) as response:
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


def has_epub(fd):
    try:
        return stat.S_ISREG(os.stat('livro.epub', dir_fd=fd, follow_symlinks=False).st_mode)
    except FileNotFoundError:
        return False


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
                        flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
                        with os.fdopen(os.open('livro.json', flags, dir_fd=fd), 'rb') as stream:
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
    def search(q: str = Query('', max_length=200), page: int = Query(1, ge=1)):
        saved = saved_books()
        if len(q.strip()) < 2:
            return dict(books=sorted(saved.values(), key=lambda book: book['title'].casefold()), hasNext=False)

        params = urlencode(dict(search=q.strip(), page=page, copyright='false', mime_type='application/epub+zip'))
        try:
            data = json.loads(fetch('https://gutendex.com/books/?' + params, 2 * 1024 * 1024))
            books = []
            for item in data['results']:
                book_id = int(item['id'])
                author = '; '.join(person['name'] for person in item['authors'])[:500]
                books.append(dict(id=book_id, title=item['title'][:500], author=author,
                                  path=saved[book_id]['path'] if book_id in saved else None))
            return dict(books=books, hasNext=bool(data['next']))
        except (OSError, ValueError, KeyError, TypeError) as error:
            raise HTTPException(502, 'Catálogo do Projeto Gutenberg indisponível. Tente novamente.') from error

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
                return dict(path=book_path(book.id))
        data = fetch_epub(book.id)
        metadata = dict(title=book.title, author=book.author, file='livro.epub')
        with book_folder(book.id) as fd:
            write_once(fd, 'livro.json', json.dumps(metadata, ensure_ascii=False).encode())
            write_once(fd, 'livro.epub', data)
            if not has_epub(fd):
                raise HTTPException(409, 'Já existe um item com esse nome na biblioteca.')
        return dict(path=book_path(book.id))

    return router
