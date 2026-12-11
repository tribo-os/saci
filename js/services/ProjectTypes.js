/**
 * Saci File Manager — ProjectTypes
 *
 * Reconhece que tipo de projeto uma pasta contém a partir dos arquivos-marco
 * que ela expõe (package.json, .venv, Cargo.toml…), como descrito em saci.md.
 *
 * A detecção é síncrona e pura: o WorkspaceFS já entrega, em cada pasta, a
 * lista `markers` com os nomes relevantes — assim o backend poderá calcular a
 * mesma lista sem que a interface faça uma requisição por pasta.
 */

/** Nomes que o sistema de arquivos precisa reportar para a detecção funcionar. */
export const PROJECT_MARKERS = [
  'package.json', 'node_modules', 'deno.json', 'bun.lockb',
  'pyproject.toml', 'requirements.txt', 'main.py', 'manage.py', '.venv', 'venv', 'Pipfile',
  'Cargo.toml', 'go.mod', 'pom.xml', 'build.gradle', 'Gemfile', 'composer.json',
  'Dockerfile', 'docker-compose.yml', 'Makefile', 'CMakeLists.txt',
  'index.html', '.git', '.env'
];

/**
 * Regras em ordem de prioridade: a primeira que casar define o projeto.
 * `run` descreve o comando que o backend executará — hoje a interface apenas
 * o anuncia.
 */
const RULES = [
  {
    id: 'node',
    when: (m) => m.has('package.json'),
    label: 'Node.js',
    icon: 'nodejs',
    accent: '#5FA04E',
    run: { label: 'npm run dev', command: 'npm run dev' },
    extras: (m) => (m.has('node_modules') ? [] : ['dependências não instaladas'])
  },
  {
    id: 'python',
    when: (m) => m.has('pyproject.toml') || m.has('requirements.txt') || m.has('manage.py') || m.has('main.py') || m.has('Pipfile'),
    label: 'Python',
    icon: 'python',
    accent: '#4B8BBE',
    run: (m) => (m.has('manage.py')
      ? { label: 'python manage.py runserver', command: 'python manage.py runserver' }
      : { label: 'python main.py', command: 'python main.py' }),
    extras: (m) => (m.has('.venv') || m.has('venv') ? ['ambiente virtual local'] : ['sem ambiente virtual'])
  },
  { id: 'rust', when: (m) => m.has('Cargo.toml'), label: 'Rust', icon: 'rust', accent: '#CE422B', run: { label: 'cargo run', command: 'cargo run' } },
  { id: 'go', when: (m) => m.has('go.mod'), label: 'Go', icon: 'golang', accent: '#00ADD8', run: { label: 'go run .', command: 'go run .' } },
  { id: 'java', when: (m) => m.has('pom.xml') || m.has('build.gradle'), label: 'Java', icon: 'java', accent: '#E76F00' },
  { id: 'ruby', when: (m) => m.has('Gemfile'), label: 'Ruby', icon: 'ruby', accent: '#CC342D' },
  { id: 'php', when: (m) => m.has('composer.json'), label: 'PHP', icon: 'php', accent: '#777BB4' },
  {
    id: 'static',
    // index.html sem package.json: o Saci sobe um servidor estático.
    when: (m) => m.has('index.html'),
    label: 'Site estático',
    icon: 'browser',
    accent: '#D4A017',
    run: { label: 'servidor local', command: 'python -m http.server' }
  },
  { id: 'docker', when: (m) => m.has('Dockerfile') || m.has('docker-compose.yml'), label: 'Contêiner', icon: 'docker', accent: '#2496ED' },
  { id: 'make', when: (m) => m.has('Makefile') || m.has('CMakeLists.txt'), label: 'Build', icon: 'build-tool', accent: '#95A5A6' }
];

/**
 * Identifica o projeto de uma pasta.
 * @param {{type: string, markers?: Array<string>}} entry
 * @returns {{id: string, label: string, icon: string, accent: string,
 *            run: {label: string, command: string}|null, hints: Array<string>,
 *            git: boolean, venv: boolean}|null}
 */
export function detectProject(entry) {
  if (!entry || entry.type !== 'dir' || !entry.markers?.length) return null;

  const markers = new Set(entry.markers);
  const rule = RULES.find(candidate => candidate.when(markers));
  const git = markers.has('.git');

  if (!rule) {
    // Uma pasta pode não ser um projeto reconhecido e ainda assim ser um repositório.
    return git
      ? { id: 'git', label: 'Repositório', icon: 'git', accent: '#F05033', run: null, hints: ['.git'], git: true, venv: false }
      : null;
  }

  const extras = typeof rule.extras === 'function' ? rule.extras(markers) : [];

  return {
    id: rule.id,
    label: rule.label,
    icon: rule.icon,
    accent: rule.accent,
    run: typeof rule.run === 'function' ? rule.run(markers) : (rule.run || null),
    hints: [...entry.markers.filter(name => name !== '.git'), ...extras],
    git,
    venv: markers.has('.venv') || markers.has('venv')
  };
}
