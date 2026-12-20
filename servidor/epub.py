"""Read the EPUB package manifest for cover discovery."""

from pathlib import PurePosixPath
import posixpath
from urllib.parse import unquote, urlsplit
from xml.etree import ElementTree

MAX_XML = 1024 * 1024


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

