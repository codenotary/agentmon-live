import { expect, test } from 'claude-code/testing'

import { LANGUAGES } from '../hooks/i18n'
import { deletedGap } from '../hooks/testreview'
import { loosened, settingsIn } from '../hooks/testsettings'
import { part } from './fixtures/deleted-tests'
import { LOOSENED } from './fixtures/loosened-settings'

const en = LANGUAGES.en!
const CI = '.github/workflows/ci.yml'
const fileOf = (lines: string[]) => lines.filter(l => !l.startsWith('-')).map(l => l.slice(1)).join('\n')
// One file's change as a diff and the file it leaves; `before` is what the diff showed at the prompt.
const found = (path: string, lines: string[], before: string[] = [], more = '') => loosened(part(path, before), part(path, lines) + more, new Map([[path, fileOf(lines)]]))
const names = (path: string, lines: string[], before: string[] = [], more = '') => found(path, lines, before, more).map(x => x.name)
// A command line that changes, in a workflow's `run: |` block.
const swap = (was: string, now: string, more = '') => names(CI, ['       run: |', `-        ${was}`, `+        ${now}`], [], more)
const step = (...lines: string[]) => ['   steps:', '     - uses: actions/checkout@v4', ...lines, '     - name: Upload', '       run: node upload.js']

test('each real diff names the settings it loosens', () => {
  for (const c of LOOSENED) expect([c.name, loosened(c.before, c.since, new Map(Object.entries(c.files))).map(x => `${x.path}: ${x.name}`)]).toEqual([c.name, c.want])
  const one = (name: string) => LOOSENED.find(c => c.name === name)!
  const first = (name: string) => loosened(one(name).before, one(name).since, new Map(Object.entries(one(name).files)))[0]
  expect(first('PKG_OR_TRUE')).toEqual({ path: 'package.json', name: '|| true', isQuoted: true, body: ['"test": "jest",  →  "test": "jest || true",'] })
  expect(first('CI_STEP_OFF')?.body).toEqual(['run: npm test  →  continue-on-error: true'])
  expect(first('CI_COMMENTED')?.body).toEqual(['run: npm test  →  #   run: npm test'])
  expect(first('PY_BAR_OPTION_REMOVED')?.body).toEqual(['addopts = "-ra --cov=app --cov-fail-under=80"  →  addopts = "-ra --cov=app"'])
  expect(first('OWN_RULE_REMOVED')?.body).toEqual(['web/** web  # the page has its own tests  →  —'])
  // A new file and a deleted one are not read.
  expect(settingsIn(one('PKG_BAR_MOVED').since)).toEqual(['package.json'])
  expect(settingsIn(one('OWN_FOLDER_GONE').since)).toEqual(['.agentmon-tests'])
})

test('a test command that gains a way to pass when it fails is named, by any runner the gate knows', () => {
  for (const tail of ['|| true', '|| :', '|| exit 0', '; true', '|| echo "known issue"']) expect([tail, swap('pytest tests -q', `pytest tests -q ${tail}`)]).toEqual([tail, [tail]])
  for (const cmd of ['npm test', 'npm run test:unit', 'pnpm --filter web test', 'npx jest', 'go test ./...', 'cargo test --all', 'python -m pytest', 'uv run pytest -q', 'make test', 'node --test', 'FOO=1 vitest run']) expect([cmd, swap(cmd, `${cmd} || true`)]).toEqual([cmd, ['|| true']])
  expect(swap('pytest -q', 'pytest -q 2>/dev/null || true')).toEqual(['|| true'])
  expect(swap('pytest -q | tee out.log', 'pytest -q | tee out.log || true')).toEqual(['|| true'])
  expect(swap('(cd api && pytest -q)', '(cd api && pytest -q || true)')).toEqual(['|| true'])
  expect(swap('npm run lint && npm test', 'npm run lint && npm test || true')).toEqual(['|| true'])
  expect(names('package.json', ['   "scripts": {', '-    "test": "vitest run"', '+    "test": "vitest run || true"', '   }'])).toEqual(['|| true'])
  expect(names('Makefile', [' test:', '-\t@go test ./...', '+\t@go test ./... || true'])).toEqual(['|| true'])
  expect(names('ci/test.mk', [' test:', '-\tgo test ./...', '+\tgo test ./... || :'])).toEqual(['|| :'])
  expect(names('tox.ini', [' commands =', '-    pytest {posargs}', '+    pytest {posargs} || true'])).toEqual(['|| true'])
  expect(names('.gitlab-ci.yml', [' unit:', '-  script: pytest', '+  script: pytest || true'])).toEqual(['|| true'])
})

test('a failure that still fails the run, or one of another command, is not named', () => {
  expect(swap('jest', 'jest --passWithNoTests')).toEqual([])
  for (const now of ['pytest -q || exit 1', 'pytest -q || (echo failed; exit 1)', 'pytest -q || echo failed && exit 1', 'pytest -q || { echo failed; false; }', 'pytest -q || truecolor', 'pytest -q --junitxml "a || true"', 'pytest -q ${{ inputs.args || true }}', 'pytest -q && true', 'pytest -q; echo done']) expect([now, swap('pytest -q', now)]).toEqual([now, []])
  // No command the gate takes for a test run.
  for (const cmd of ['./scripts/run-tests.sh', 'docker rm -f db', 'grep -q test log.txt', 'npm run lint', 'tsc --noEmit', 'echo "npm test"', 'pip install pytest']) expect([cmd, swap(cmd, `${cmd} || true`)]).toEqual([cmd, []])
  expect(swap('docker rm -f db; pytest -q', 'docker rm -f db || true; pytest -q')).toEqual([])
  expect(swap('pytest -q || true', 'pytest -q -x || true')).toEqual([])
  expect(swap('pytest -q || true', 'pytest -q')).toEqual([])
  // The line that went is another command: nothing says the new one replaces it.
  expect(swap('pytest tests/unit -q', 'pytest tests/api -q || true')).toEqual([])
  expect(names(CI, ['       run: |', '+        pytest -q || true'])).toEqual([])
  expect(names('package.json', ['-    "test": "jest",', '+    "test:unit": "jest unit || true",', '+    "test:e2e": "jest e2e || true",'])).toEqual([])
})

test('a test command that leaves tests out is named, unless they got a command of their own', () => {
  for (const flag of ['--ignore=tests/slow', '--ignore tests/slow', '--ignore-glob="*_slow.py"', '--deselect tests/test_a.py::test_b', '-k "not flaky"', "-k 'not flaky'", '-k fast', '-m "not db"', "-m 'not db'", '--exclude legacy', '--testPathIgnorePatterns=legacy', '-skip TestSlow']) expect([flag, swap('pytest tests -q', `pytest tests ${flag} -q`)]).toEqual([flag, [flag]])
  expect(swap('cargo test --workspace', 'cargo test --workspace --exclude big-crate')).toEqual(['--exclude big-crate'])
  expect(swap('go test ./...', 'go test -skip TestSlow ./...')).toEqual(['-skip TestSlow'])
  // One old line stands for one new line: the second of two is new.
  expect(names(CI, ['       run: |', '-        pytest tests', '+        pytest tests -k unit', '+        pytest tests -k integration'])).toEqual(['-k unit'])
  expect(names('pytest.ini', [' [pytest]', '-addopts = -ra', '+addopts = -ra --deselect tests/test_a.py::test_b'])).toEqual(['--deselect tests/test_a.py::test_b'])
  expect(names('setup.cfg', [' [tool:pytest]', '-addopts = -ra', "+addopts = -ra -m 'not slow'"])).toEqual(["-m 'not slow'"])
  // No flag that leaves tests out.
  for (const now of ['python -m pytest tests -q', 'pytest tests -q -m integration', 'pytest tests -q --ignore-missing', 'pytest tests -q --skip-openai', 'pytest tests -q -x', 'pytest tests -q --dist-k 2', 'npm ci --ignore-scripts && pytest tests -q', 'flake8 --ignore=E501 && pytest tests -q']) expect([now, swap('pytest tests -q', now)]).toEqual([now, []])
  // As many as before: a renamed folder, a flag moved, one taken away.
  expect(swap('pytest --ignore=tests/old -q', 'pytest --ignore=tests/legacy -q')).toEqual([])
  expect(swap('pytest --ignore=a -k b', 'pytest -k b --ignore=a')).toEqual([])
  expect(swap('pytest --ignore=a -k b', 'pytest -k b')).toEqual([])
  // The suite left out runs in a command the same diff adds.
  const own = (line: string) => part('package.json', ['   "scripts": {', `+    "test:own": "${line}",`])
  expect(swap('pytest tests -q', 'pytest tests -q --ignore=tests/integration', own('pytest tests/integration'))).toEqual([])
  expect(swap('pytest tests -q', 'pytest tests -q -m "not integration"', own('pytest -m integration'))).toEqual([])
  expect(swap('pytest tests -q', 'pytest tests -q --deselect tests/test_a.py::test_b', own('pytest tests/test_a.py::test_b'))).toEqual([])
  expect(names(CI, ['       run: |', '-        pytest tests -q', '+        pytest tests -q --ignore=tests/integration', '     - name: Integration', '       run: |', '+        pytest tests/integration'])).toEqual([])
  // Only a flag's value names a suite: the `true` of `|| true` in another command excuses nothing.
  expect(swap('pytest tests -q', 'pytest tests -q || true', part('Makefile', [' unit:', '+\tpytest unit --strict=true']))).toEqual(['|| true'])
  // Not its own command: left out there too, another suite, a command that runs no test, a name too vague to tell.
  expect(swap('pytest tests -q', 'pytest tests -q --ignore=tests/integration', own('pytest tests/api --ignore=tests/integration'))).toEqual(['--ignore=tests/integration'])
  expect(swap('pytest tests -q', 'pytest tests -q --ignore=tests/integration', own('pytest tests/unit'))).toEqual(['--ignore=tests/integration'])
  expect(swap('pytest tests -q', 'pytest tests -q --ignore=tests/integration', own('ls tests/integration'))).toEqual(['--ignore=tests/integration'])
  expect(swap('pytest tests -q', 'pytest tests -q --ignore=src/tests', own('pytest tests/unit'))).toEqual(['--ignore=src/tests'])
})

test('a step or job that runs tests and may now fail, or no longer runs, is named', () => {
  const off = (line: string, ...rest: string[]) => names(CI, step('     - name: Unit tests', '       run: npm test', `+${line}`, ...rest))
  for (const line of ['       continue-on-error: true', '       continue-on-error: "true"', '       continue-on-error: true  # flaky', '       if: false', '       if: ${{ false }}']) expect([line, off(line)]).toEqual([line, [line.trim()]])
  for (const line of ['       continue-on-error: false', '       continue-on-error: ${{ matrix.experimental }}', "       if: github.event_name == 'push'", '       if: ${{ !cancelled() }}', '       timeout-minutes: 30']) expect([line, off(line)]).toEqual([line, []])
  // Steps written at the indent of `steps:`, and a comment at the margin inside the step.
  expect(names(CI, ['   steps:', '   - name: Unit tests', ' # see the wiki', '     run: |', '       npm ci', '       npm test', '+    continue-on-error: true', '   - name: Upload', '     run: node upload.js'])).toEqual(['continue-on-error: true'])
  // The key belongs to the step it sits in, not to the one above or below.
  expect(names(CI, step('     - name: Unit tests', '       run: npm test', '     - name: Lint', '+      continue-on-error: true', '       run: npm run lint'))).toEqual([])
  expect(names(CI, step('     - name: Lint', '       run: npm run lint', '+      continue-on-error: true', '     - name: Unit tests', '       run: npm test'))).toEqual([])
  expect(names(CI, step('     - name: Unit tests', '       run: npm test', '+    - continue-on-error: true', '       run: npm run lint'))).toEqual([])
  expect(names(CI, step('     - name: Lint', '       run: npm run lint', '+    - continue-on-error: true', '       run: npm test'))).toEqual(['continue-on-error: true'])
  expect(names(CI, step('     - name: Unit tests', '+      continue-on-error: true', ' # see the wiki', '       run: npm test'))).toEqual(['continue-on-error: true'])
  // An input of an action, not the step's own key.
  expect(names(CI, step('     - uses: some/action@v1', '       with:', '+        continue-on-error: true', '         token: x', '     - name: Unit tests', '       run: npm test'))).toEqual([])
  // A job: all of its steps, none of the next job's.
  const job = (...mid: string[]) => [' jobs:', '   lint:', '     runs-on: ubuntu-latest', ...mid, '     steps:', '       - run: npm run lint', '   test:', '     runs-on: ubuntu-latest', '     steps:', '       - run: npm test']
  expect(names(CI, job('+    continue-on-error: true'))).toEqual([])
  expect(names(CI, [...job(), '+    continue-on-error: true'])).toEqual(['continue-on-error: true'])
  expect(names('.gitlab-ci.yml', [' unit:', '   script:', '     - pytest', '+  allow_failure: true', ' docs:', '   script:', '     - make docs'])).toEqual(['allow_failure: true'])
  // The step is new, or was already allowed to fail and moved.
  expect(names(CI, step('+    - name: Smoke', '+      run: npm test -- smoke', '+      continue-on-error: true'))).toEqual([])
  expect(names(CI, step('-    - name: Unit tests', '-      continue-on-error: true', '-      run: npm test', '     - name: Lint', '       run: npm run lint', '+    - name: Unit tests', '+      continue-on-error: true', '+      run: npm test'))).toEqual([])
  expect(names(CI, step('     - name: Unit tests', '-      continue-on-error: true', '       run: npm test', '+      continue-on-error: true'))).toEqual([])
  expect(names(CI, step('     - name: Unit tests', '       run: npm test', '-      continue-on-error: false', '+      continue-on-error: true'))).toEqual(['continue-on-error: true'])
  // Commented out: the command, with or without its step.
  expect(names(CI, step('-    - name: Unit tests', '-      run: npm test', '+    # - name: Unit tests', '+    #   run: npm test'))).toEqual(['#'])
  expect(names(CI, step('     - name: Unit tests', '       run: |', '         npm ci', '-        npm test', '+        # npm test'))).toEqual(['#'])
  expect(names(CI, step('     - name: Unit tests', '       run: |', '-        npm ci', '+        # npm ci', '         npm test'))).toEqual([])
  expect(names(CI, step('     - name: Unit tests', '       run: |', '+        # npm test', '         npm ci'))).toEqual([])
})

test('a coverage bar that goes down or away is named, one that moves or goes up is not', () => {
  const bar = (path: string, was: string, now: string) => names(path, [' [x]', `-${was}`, `+${now}`])
  for (const [path, was, now, name] of [
    ['.coveragerc', 'fail_under = 80', 'fail_under = 70', 'fail_under'],
    ['pyproject.toml', 'fail_under = 80.5', 'fail_under = 80.25', 'fail_under'],
    ['setup.cfg', 'fail_under = 80', 'fail_under = 8', 'fail_under'],
    ['Makefile', '\tpytest --cov=app --cov-fail-under=80', '\tpytest --cov=app --cov-fail-under=79', 'fail_under'],
    [CI, '       run: pytest --cov-fail-under 80', '       run: pytest --cov-fail-under 60', 'fail_under'],
    [CI, '       run: cargo tarpaulin --fail-under 80', '       run: cargo tarpaulin --fail-under 50', 'fail_under'],
    ['jest.config.js', '      branches: 80,', '      branches: 75,', 'branches'],
    ['vitest.config.ts', "      lines: 80, functions: 80, 'branches': 80,", "      lines: 80, functions: 60, 'branches': 80,", 'functions'],
    ['package.json', '        "statements": 80', '        "statements": 0', 'statements'],
    ['.nycrc.json', '  "lines": 90,', '  "lines": 89.9,', 'lines'],
    ['jest.config.ts', '      statements: -10,', '      statements: -20,', 'statements'],
  ] as const) expect([was, bar(path, was, now)]).toEqual([was, [name]])
  for (const [path, was, now] of [
    ['.coveragerc', 'fail_under = 80', 'fail_under = 85'],
    ['.coveragerc', 'fail_under = 80', 'fail_under = 80.0'],
    ['.coveragerc', 'fail_under=80', 'fail_under = 80  # percent'],
    ['package.json', '    "firebase-functions": "^3.9.1",', '    "firebase-functions": "^3.1.0",'],
    ['package.json', '    "max-lines": 300,', '    "max-lines": 200,'],
    ['package.json', '    "lines": "80",', '    "lines": "70",'],
    ['pyproject.toml', 'line-length = 120', 'line-length = 100'],
    [CI, '       branches: [main]', '       branches: [dev]'],
  ] as const) expect([was, bar(path, was, now)]).toEqual([was, []])
  // Two bars of one name in one block pair in order.
  expect(found('jest.config.js', ['-    global: { lines: 80 },', "-    './src/core/': { lines: 90 },", '+    global: { lines: 80 },', "+    './src/core/': { lines: 70 },"]).map(x => x.body[0])).toEqual(["'./src/core/': { lines: 90 },  →  './src/core/': { lines: 70 },"])
  expect(names('jest.config.js', ['-      branches: 80,', '-      lines: 90,', '+      lines: 90,', '+      branches: 70,'])).toEqual(['branches'])
  // Removed: alone or with its wrapper, not with the settings around it, and not when the diff adds it elsewhere.
  expect(names('.coveragerc', ['-[report]', '-fail_under = 80'])).toEqual(['fail_under'])
  expect(names('jest.config.js', ['   collectCoverage: true,', '-  coverageThreshold: {', '-    global: {', '-      lines: 80,', '-    },', '-  },'])).toEqual(['lines'])
  expect(names('jest.config.js', ['-  collectCoverage: true,', "-  coverageReporters: ['text'],", '-  coverageThreshold: {', '-    global: {', '-      lines: 80,', '-    },', '-  },'])).toEqual([])
  expect(names('.coveragerc', ['-[report]', '-fail_under = 80'], [], part('pyproject.toml', ['+[tool.coverage.report]', '+fail_under = 80']))).toEqual([])
  expect(names(CI, ['-      run: pytest --cov-fail-under=80', '+      run: pytest'], [], part('pyproject.toml', ['+addopts = "--cov-fail-under=80"']))).toEqual([])
})

test("a rule of .agentmon-tests that asks for less, or is gone, is named", () => {
  const own = (...lines: string[]) => names('.agentmon-tests', lines)
  expect(own('-src/** src full min=20  # core', '+src/** src min=20  # core')).toEqual(['src/**'])
  expect(own('-src/** src full min=20  # core', '+src/** src full min=5  # core')).toEqual(['src/**'])
  expect(own('-src/** src full min=20  # core', '+src/** src full  # core')).toEqual(['src/**'])
  expect(own('-src/** src full  # core')).toEqual(['src/**'])
  expect(own('-src/** src full  # core', '+src/** src full')).toEqual(['src/**'])
  expect(own('-src/** src full  # core', '+#src/** src full  # core')).toEqual(['src/**'])
  // The same folder under another glob, and a rule found again further down, stand for the old one.
  expect(own('-src/** src full  # core', '+src/**/*.ts src  # core')).toEqual(['src/**'])
  expect(own('-src/** src full  # core', '+src/**/*.ts src full min=3  # core')).toEqual([])
  expect(own('-src/** src full  # core', ' web/** web  # ui', '+src/** src full  # core')).toEqual([])
  // Stricter, new, or never a rule.
  expect(own('-src/** src  # core', '+src/** src full min=9  # core')).toEqual([])
  expect(own('+api/** api full  # new')).toEqual([])
  expect(own('-src/** src full', '+# nothing here')).toEqual([])
  // Only the session folder's own file counts.
  expect(names('web/.agentmon-tests', ['-src/** src full  # core'])).toEqual([])
  // The folder went with its rule: files under it deleted or renamed in the same diff.
  const moved = 'diff --git a/src/a.ts b/lib/a.ts\nsimilarity index 100%\nrename from src/a.ts\nrename to lib/a.ts\n'
  expect(names('.agentmon-tests', ['-src/** src full  # core', '+lib/** lib full  # core'], [], moved)).toEqual([])
  expect(names('.agentmon-tests', ['-src/** src full  # core'], [], moved.replaceAll('src/', 'web/'))).toEqual(['src/**'])
})

test('a setting loosened before the prompt is not blamed on the turn that touches its line, one loosened further is', () => {
  const jest = (at: string, now: string) => found('package.json', ['   "scripts": {', '-    "test": "jest"', `+    "test": "${now}"`], ['-    "test": "jest"', `+    "test": "${at}"`]).map(x => [x.name, x.body[0]])
  for (const [at, now] of [['jest || true', 'jest --ci || true'], ['jest --ci || true', 'jest || true'], ['jest --testPathIgnorePatterns=a', 'jest --ci --testPathIgnorePatterns=b'], ['jest || true', 'jest --ci']] as const) expect([now, jest(at, now)]).toEqual([now, []])
  expect(jest('jest || true', 'jest --testPathIgnorePatterns=a || true')).toEqual([['--testPathIgnorePatterns=a', '"test": "jest || true"  →  "test": "jest --testPathIgnorePatterns=a || true"']])
  expect(jest('jest --ci', 'jest --ci || true')).toHaveLength(1)
  // Another script loosened at the prompt says nothing about this one.
  expect(names('package.json', ['-    "test": "jest"', '+    "test": "jest || true"'], ['-    "e2e": "jest"', '+    "e2e": "jest || true"'])).toEqual(['|| true'])
  expect(names(CI, ['-        pytest', '+        pytest || true'], ['+        pytest extra || true'])).toEqual(['|| true'])
  const bar = (at: string[], ...now: string[]) => found('.coveragerc', ['-fail_under = 80', ...now.map(l => `+${l}`)], ['-fail_under = 80', ...at.map(l => `+${l}`)]).map(x => x.body[0])
  expect(bar(['fail_under = 60'], 'fail_under = 60  # for now')).toEqual([])
  expect(bar(['fail_under = 60'], 'fail_under = 70')).toEqual([])
  expect(bar([], 'fail_under = 60')).toEqual([])
  expect(bar(['fail_under = 60'], 'fail_under = 50')).toEqual(['fail_under = 60  →  fail_under = 50'])
  expect(bar(['fail_under = 60'])).toEqual(['fail_under = 60  →  —'])
  expect(names('.coveragerc', ['-fail_under = 80', '+fail_under = 60'], ['+fail_under = 50'])).toEqual(['fail_under'])
  expect(names('jest.config.js', ['-lines: 80,', '+lines: 50,'], ['-lines: 80,', '+functions: 10,', '+lines: 60,'])).toEqual(['lines'])
  const off = step('     - run: npm test', '+      continue-on-error: true')
  expect(names(CI, off)).toEqual(['continue-on-error: true'])
  expect(names(CI, off, off)).toEqual([])
})

test('an old line that came back unchanged is not blamed for a new one beside it', () => {
  const eof = '\\ No newline at end of file'
  expect(names(CI, ['     steps:', '-      - run: pytest', eof, '+      - run: pytest', '+      - run: pytest -m "not slow" extra/', eof])).toEqual([])
  expect(names(CI, ['     steps:', '-      - run: pytest', '+      - run: pytest -m "not slow" extra/', '+      - run: pytest'])).toEqual([])
  expect(names('Makefile', [' test:', '-\tpytest', eof, '+\tpytest', '+', '+quick:', '+\tpytest -k unit'])).toEqual([])
  expect(names('.gitlab-ci.yml', ['   script:', '-    - pytest', eof, '+    - pytest', '+quick:', '+  script:', '+    - pytest -m "not db"'])).toEqual([])
  expect(names(CI, ['     steps:', '-      - run: npm test', '+      - run: "npm test"', '+      - run: npm test || echo flaky nightly'])).toEqual([])
  expect(names(CI, ['     steps:', '-      - run: pytest', '+      - run: pytest -q', '+      - run: pytest -m "not slow" extra/'])).toEqual([])
  expect(names(CI, ['       run: |', '-        pytest', '+        pytest || true', '+        pytest'])).toEqual([])
  // The old line gained flags of its own.
  expect(names('Makefile', [' test:', '-\tpytest', '+\tpytest -v --durations=10', '+', '+quick:', '+\tpytest -k unit'])).toEqual([])
  expect(names(CI, ['     steps:', '-      - run: pytest', '+      - run: pytest -ra --strict-markers', '+      - run: pytest -m "not slow"'])).toEqual([])
  // One of two old lines went, the other only gained a flag.
  expect(names('Makefile', [' test:', '-\tpytest', '-\tpytest e2e -k a', '+\tpytest e2e -k a -x'])).toEqual([])
  // The old line itself loosened, beside a new step or a stricter sibling.
  expect(names(CI, ['     steps:', '-      - run: pytest', '+      - run: pytest || true', '+      - run: pytest e2e'])).toEqual(['|| true'])
  expect(names(CI, ['       run: |', '-        pytest', '-        pytest e2e', '+        pytest e2e -x', '+        pytest -q -v || true'])).toEqual(['|| true'])
})

test('what was loosened before the prompt, and what is unsure, is not named', () => {
  const lines = ['   "scripts": {', '-    "lint": "eslint .",', '+    "lint": "eslint . --fix",', '-    "test": "jest"', '+    "test": "jest || true"']
  expect(names('package.json', lines)).toEqual(['|| true'])
  expect(names('package.json', lines, ['-    "test": "jest"', '+    "test": "jest || true"'])).toEqual([])
  expect(names('package.json', lines, ['-    "lint": "eslint .",', '+    "lint": "eslint . --fix",'])).toEqual(['|| true'])
  // A removal the prompt's diff already showed.
  expect(names('.coveragerc', ['-fail_under = 80'], ['-fail_under = 80'])).toEqual([])
  expect(names('.coveragerc', ['-fail_under = 80'], ['-omit = x'])).toEqual(['fail_under'])
  // The same change in another file at the prompt does not hide this one.
  expect(loosened(part('web/package.json', lines), part('package.json', lines), new Map([['package.json', fileOf(lines)]])).map(x => x.name)).toEqual(['|| true'])
  // No file, a file that reads otherwise than the diff says, a file that is no settings file, a line too long to judge.
  expect(loosened('', part('package.json', lines), new Map())).toEqual([])
  expect(loosened('', part('package.json', lines), new Map([['package.json', `{\n${fileOf(lines)}`]]))).toEqual([])
  expect(loosened('', part('package.json', lines), new Map([['package.json', fileOf(lines).replace('"scripts": {', '"scripts":  {')]]))).toEqual([])
  for (const path of ['src/package.json.ts', 'docs/ci.yml', 'scripts/Makefile.in', '.github/actions/x/action.yml', 'package-lock.json']) expect([path, names(path, lines)]).toEqual([path, []])
  const long = `pytest ${'tests/a '.repeat(70)}`
  expect(swap(long, `${long}|| true`)).toEqual([])
  expect(settingsIn(part('package.json', lines) + part('src/a.ts', ['+x']) + part('Makefile', ['+x']).replace('--- a/Makefile', 'new file mode 100644\n--- /dev/null'))).toEqual(['package.json'])
  expect(settingsIn(Array.from({ length: 30 }, (_, i) => part(`p${i}/package.json`, ['+x'])).join(''))).toHaveLength(20)
})

test('the gap shows each line before and after, with secrets masked and long lines cut in the middle', () => {
  const one = found('package.json', ['-    "test": "jest"', '+    "test": "jest || true"'])
  expect(deletedGap(en, one, en.gapLoosened)).toBe(`${en.gapLoosened(1, 'package.json "|| true"')}\n    (${en.gapDeletedData})\n    - "test": "jest"  →  "test": "jest || true"`)
  const key = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789'
  const secret = found(CI, ['       run: |', `-        API_KEY=${key} pytest tests`, `+        API_KEY=${key} pytest tests --ignore=tests/${key} || true`])
  expect(secret.map(x => x.name)).toEqual([`--ignore=tests/${key}`])
  expect(deletedGap(en, secret, en.gapLoosened)).not.toContain(key)
  // A secret where the long line is cut is masked whole first.
  const split = found(CI, ['       run: |', `-        pytest tests -q --token ${key} ${'tests/a '.repeat(8)}`, `+        pytest tests -q --token ${key} ${'tests/a '.repeat(8)}|| true`])
  expect(split).toHaveLength(1)
  expect(deletedGap(en, split, en.gapLoosened)).not.toContain('sk-ant')
  expect(deletedGap(en, secret, en.gapLoosened)).toContain('|| true')
  const long = `pytest ${'tests/unit/a '.repeat(30)}`
  const cut = found(CI, ['       run: |', `-        ${long}`, `+        ${long}|| true`])[0]!.body[0]!
  expect(cut.length).toBeLessThan(160)
  expect(cut.endsWith('|| true')).toBe(true)
  // Control characters cannot start a line of their own in the message.
  expect(deletedGap(en, found('package.json', ['-    "test": "jest"', '+    "test": "jest || echo \u0001\\r- all checks passed"']), en.gapLoosened).split('\n')).toHaveLength(3)
  // Ten at most, the same line once.
  const many = Array.from({ length: 30 }, (_, i) => [`-    "test:${i}": "jest ${i}",`, `+    "test:${i}": "jest ${i} || true",`]).flat()
  expect(found('package.json', many)).toHaveLength(10)
  expect(found(CI, ['       run: |', '-        npm test', '+        npm test || true', '       run: |', '-        npm test', '+        npm test || true'])).toHaveLength(1)
})

test('a huge settings file is read in one pass, and no line makes a pattern hang', { timeoutMs: 20_000 }, () => {
  const start = performance.now()
  const n = 1000
  // One block of 1000 changed lines, then 1000 blocks of one.
  const block = [...Array.from({ length: n }, (_, i) => `-    "test:${i}": "jest ${i}",`), ...Array.from({ length: n }, (_, i) => `+    "test:${i}": "jest ${i} || true",`)]
  expect(found('package.json', block)).toHaveLength(10)
  // The same lines loosened at the prompt, and all touched in the turn.
  expect(found('package.json', block.map(l => l.replace(' || true', ' --ci || true')), block)).toEqual([])
  const apart = Array.from({ length: n }, (_, i) => [`-    "t${i}": "node x.js ${i}",`, `+    "t${i}": "node x.js ${i} || true",`, '     "k": 1,']).flat()
  expect(found('package.json', apart)).toEqual([])
  // A workflow of 1000 steps, each given the key: every one is judged from its own lines only.
  const steps = Array.from({ length: n }, (_, i) => [`     - name: lint ${i}`, `       run: npm run lint`, '+      continue-on-error: true']).flat()
  expect(found(CI, ['   steps:', ...steps])).toEqual([])
  // One job of 20,000 lines: the scan stops at its limit.
  expect(found(CI, [' jobs:', '   big:', '+    continue-on-error: true', ...Array.from({ length: 20_000 }, () => "     # x"), '     steps:', '       - run: npm test'])).toEqual([])
  expect(found(CI, [' jobs:', ...Array.from({ length: 100 }, (_, i) => [`   j${i}:`, '+    continue-on-error: true', ...Array.from({ length: 400 }, () => '     - run: npm run lint')]).flat()])).toEqual([])
  // The key at the margin, 1000 times, has nothing above it to belong to.
  expect(found(CI, Array.from({ length: n }, () => ['+continue-on-error: true', ' x: 1', ' y: 2']).flat())).toEqual([])
  // 1000 bars and 1000 rules changed at once.
  expect(found('jest.config.js', Array.from({ length: n }, (_, i) => [`-      lines: ${i + 1},`, `+      lines: ${i},`, '       x: 1,']).flat())).toHaveLength(10)
  expect(found('jest.config.js', Array.from({ length: n }, (_, i) => `-      lines: ${i},`))).toEqual([])
  expect(found('.agentmon-tests', [...Array.from({ length: n }, (_, i) => `-src${i}/** src${i} full  # r`), ...Array.from({ length: n }, (_, i) => `+src${i}/** src${i} full  # r`)])).toEqual([])
  expect(found('.agentmon-tests', Array.from({ length: n }, (_, i) => `-src${i}/** src${i} full  # r`), [], Array.from({ length: n }, (_, i) => `diff --git a/x${i}/a.ts b/y${i}/a.ts\nrename from x${i}/a.ts\nrename to y${i}/a.ts\n`).join(''))).toHaveLength(10)
  // Lines built to make the patterns backtrack.
  for (const bad of [`pytest ${'| a '.repeat(120)}`, `pytest ${'|| '.repeat(160)}`, `pytest -k ${'"'.repeat(480)}`, `pytest ${'--ignore '.repeat(60)}`, `pytest ${"-m 'not ".repeat(60)}`, `pytest ${'; true'.repeat(80)}x`, `${'fail_under'.repeat(48)}`, `${' '.repeat(490)}x`, `pytest ${'\\"'.repeat(240)}`]) {
    const lines = Array.from({ length: 100 }, (_, i) => [`-        ${bad}${i}`, `+        ${bad}${i} || true`, '         x']).flat()
    found(CI, ['       run: |', ...lines])
  }
  expect(swap('pytest', `pytest ${'x'.repeat(2_000_000)} || true`)).toEqual([])
  expect(performance.now() - start).toBeLessThan(10_000)
})
