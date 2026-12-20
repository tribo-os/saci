"""Read EPUB metadata and text without extracting or executing book content."""

from html.parser import HTMLParser
from pathlib import PurePosixPath
import posixpath
from urllib.parse import unquote, urlsplit
from xml.etree import ElementTree

MAX_XML = 1024 * 1024
MAX_SECTION = 2 * 1024 * 1024


def read_member(archive, name, limit):
    info = archive.getinfo(name)
    if info.file_size > limit:
        raise ValueError('Seção do EPUB excede o limite.')
    return archive.read(info)


def xml_member(archive, name):
    data = read_member(archive, name, MAX_XML)
    # An EPUB package does not need declarations for custom entities.
    if b'<!ENTITY' in data.replace(b'\x00', b'').upper():
        raise ValueError('Declaração XML incompatível.')
    return ElementTree.fromstring(data)


def package(archive):
    container = xml_member(archive, 'META-INF/container.xml')
    root = container.find('.//{*}rootfile')
    if root is None:
        raise ValueError('Manifesto do EPUB ausente.')
    path = root.attrib['full-path']
    return path, xml_member(archive, path)


def member_path(base, href):
    link = urlsplit(href)
    if link.scheme or link.netloc:
        raise ValueError('Referência externa.')
    path = posixpath.normpath(posixpath.join(posixpath.dirname(base), unquote(link.path)))
    if path.startswith('/') or '..' in PurePosixPath(path).parts:
        raise ValueError('Referência inválida dentro do EPUB.')
    return path


class Chapter(HTMLParser):
    # The UI creates these elements from plain text. Original tags, links and
    # attributes from the EPUB are never inserted into the application.
    BLOCKS = {'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'div', 'li', 'pre', 'blockquote', 'hr'}
    SKIP = {'head', 'script', 'style', 'svg', 'math', 'iframe', 'object', 'template'}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.blocks = []
        self.parts = []
        self.kind = 'p'
        self.skip = []

    def flush(self):
        raw = ''.join(self.parts)
        self.parts.clear()
        text = raw.replace('\x00', '\n').strip() if self.kind == 'pre' else '\n'.join(' '.join(line.split()) for line in raw.split('\x00')).strip()
        if text:
            self.blocks.append(dict(kind=self.kind, text=text))

    def handle_starttag(self, tag, attrs):
        if tag in self.SKIP:
            self.skip.append(tag)
        if self.skip:
            return
        if tag in self.BLOCKS:
            self.flush()
            self.kind = 'h3' if tag in {'h1', 'h2', 'h3', 'h4', 'h5', 'h6'} else tag if tag in {'pre', 'blockquote'} else 'p'
        elif tag == 'br':
            self.parts.append('\x00')

    def handle_endtag(self, tag):
        if self.skip:
            if tag == self.skip[-1]:
                self.skip.pop()
            return
        if tag in self.BLOCKS:
            self.flush()
            self.kind = 'p'

    def handle_data(self, data):
        if not self.skip:
            self.parts.append(data)


def chapter(archive, index):
    base, root = package(archive)
    manifest = {item.get('id'): item.get('href') for item in root.iterfind('./{*}manifest/{*}item')
                if item.get('media-type') in ('application/xhtml+xml', 'text/html')}
    spine = [manifest[item.get('idref')] for item in root.iterfind('./{*}spine/{*}itemref')
             if item.get('linear') != 'no' and manifest.get(item.get('idref'))]
    if not spine:
        raise ValueError('O EPUB não contém capítulos de texto.')
    if not 0 <= index < len(spine):
        raise IndexError()
    content = read_member(archive, member_path(base, spine[index]), MAX_SECTION)
    encoding = 'utf-16' if content.startswith((b'\xff\xfe', b'\xfe\xff')) else 'utf-8-sig'
    parser = Chapter()
    parser.feed(content.decode(encoding, errors='replace'))
    parser.close()
    parser.flush()
    metadata = root.find('./{*}metadata/{*}title')
    title = ''.join(metadata.itertext()).strip()[:500] if metadata is not None else ''
    return dict(title=title, total=len(spine), blocks=parser.blocks)
