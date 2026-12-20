# Saci

gerenciador de arquivos do Tribo OS.

Aplicativo web da Loja. Para instalar, sincronize o catálogo oficial e selecione o aplicativo.

## Integração com o Tribo OS

O manifesto `tribo.json` define a identidade permanente, as dependências, as permissões declaradas e a entrada. Preserve o UUID ao atualizar ou renomear o projeto.

Serviços fornecidos — workspace.files, media.music

Dependências — runtime do Tribo OS

## Licença

O código próprio segue a licença BSD-2-Clause. As bibliotecas e fontes de terceiros mantêm suas licenças. A licença do código não se estende às marcas e ilustrações.

## Índice do Projeto Gutenberg

`servidor/gutenberg.sqlite3.gz` contém um índice de metadados derivado do [CSV oficial do Projeto Gutenberg](https://www.gutenberg.org/ebooks/offline_catalogs#xmlrdfcsv). O pacote da Loja inclui esse índice inteiro para que a busca e as categorias funcionem desde a primeira abertura. O Saci guarda uma cópia por conta e tenta atualizá-la em segundo plano.

Para gerar o índice de uma publicação, use `build_catalog` em `servidor/gutenberg.py` com o CSV compactado da origem e comprima o SQLite resultante com gzip. O acervo de EPUBs baixados fica no Workspace.
