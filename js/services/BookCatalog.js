import { request } from './WorkspaceFS.js';

export const GUTENBERG_PATH = 'saci:books-gutenberg';

export function gutenbergBooks(query, page, source, mode, category, signal) {
  const params = new URLSearchParams({
    q: query, page, mode, category,
    downloaded: source === 'downloaded',
    starter_only: source === 'starter',
    categories_only: source === 'categories' && !category
  });
  return request('livros/gutenberg?' + params, '', undefined, signal);
}

export function downloadGutenbergBook(book) {
  const { id, title, author } = book;
  return request('livros/gutenberg', '', { id, title, author });
}

export async function gutenbergCover(book, signal) {
  const { jpeg } = await request(`livros/gutenberg/${book.id}/capa?local_only=${Boolean(book.path)}`, '', undefined, signal);
  return jpeg ? 'data:image/jpeg;base64,' + jpeg : '';
}
