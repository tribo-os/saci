import { request } from './WorkspaceFS.js';

export const GUTENBERG_PATH = 'saci:books-gutenberg';

export function gutenbergBooks(query, page, downloaded) {
  const params = new URLSearchParams({ q: query, page, downloaded });
  return request('livros/gutenberg?' + params);
}

export function downloadGutenbergBook(book) {
  const { id, title, author } = book;
  return request('livros/gutenberg', '', { id, title, author });
}
