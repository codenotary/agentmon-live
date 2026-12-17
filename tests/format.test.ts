import { expect, test } from 'claude-code/testing'

import { brief, describe, dropHeredocs, failLine, findCheck, findChecks, gitSteps, isNewer, mask, outcomeOf, percent, testsOf } from '../hooks/format'
import { bump } from '../hooks/insights'

test('findCheck on a 200 KB command of unterminated heredocs stays fast', () => {
  const command = 'npm test\n' + '<<A\n'.repeat(50_000)
  // The input cap keeps this near 0.3 s; without it the heredoc pattern takes about half a minute. The limit leaves room for a slow machine.
  const t = performance.now()
  expect(findCheck(command)?.kind).toBe('test')
  expect(performance.now() - t).toBeLessThan(2000)
})

test('dropHeredocs takes out each closed heredoc and leaves an unclosed opener', () => {
  expect(dropHeredocs('cat <<EOF > a\nnpm test\nEOF\nnpm run lint')).toBe('cat \nnpm run lint')
  expect(dropHeredocs("cat <<-'X'\n  body\n  X\ndone")).toBe('cat \ndone')
  // An opener whose tag never closes stays, and a later one on the line is tried.
  expect(dropHeredocs('a <<A <<B\nbody\nB\nnext')).toBe('a <<A \nnext')
  expect(dropHeredocs('cat <<EOF\nnpm test')).toBe('cat <<EOF\nnpm test')
  // Two in a row, and an empty one.
  expect(dropHeredocs('x <<A\n1\nA\ny <<B\nB\nz')).toBe('x \ny \nz')
  expect(findCheck('cat <<EOF\nnpm test\nEOF')).toBeUndefined()
})

test('outcomeOf reads the summary before test names', () => {
  const pass = ' ✓ reports 2 errors [1ms]\n ✓ fail path is handled\n ✖ FAIL label renders\n\n 3 pass\n 0 fail\nRan 3 tests across 1 files.'
  expect(outcomeOf(pass, 'test')).toBe('ok')
  expect(outcomeOf(pass.replace('3 pass\n 0 fail', '2 pass\n 1 fail'), 'test')).toBe('failed')
  const jest = 'PASS src/a.test.ts\n  ✓ shows 2 errors\n  ✓ fail is ok\n\nTests:       2 passed, 2 total\nTime:        1 s'
  expect(outcomeOf(jest, 'test')).toBe('ok')
  expect(outcomeOf(jest.replace('2 passed, 2 total', '1 failed, 1 passed, 2 total'), 'test')).toBe('failed')
  expect(outcomeOf('src/a.ts(1,1): error TS2322: x\nFound 1 error.', 'typecheck')).toBe('failed')
  expect(outcomeOf('', 'lint')).toBe('ok')
  expect(outcomeOf('', 'test')).toBe('unknown')
})

test('findCheck reads Gradle tasks with a project path, flags and the Windows wrapper', () => {
  const kinds: [string, string | undefined][] = [
    ['./gradlew :app:testDebugUnitTest', 'test'],
    ["./gradlew :app:testDebugUnitTest --tests 'com.example.WidgetTest'", 'test'],
    ['./gradlew :market:test', 'test'],
    ['./gradlew :app:connectedDebugAndroidTest', 'test'],
    ['./gradlew check', 'test'],
    ['./gradlew --no-daemon :app:assembleDebug :app:testDebugUnitTest', 'test'],
    ['.\\gradlew.bat :app:testDebugUnitTest', 'test'],
    ['./gradlew :app:assembleDebug', 'build'],
    ['./gradlew :app:bundleRelease', 'build'],
    ['./gradlew :app:assembleDebug -x test', 'build'],
    ['./gradlew assembleRelease --exclude-task test', 'build'],
    ['./gradlew :app:lintDebug', 'lint'],
    ['./gradlew ktlintCheck', 'lint'],
    ['./gradlew :app:compileDebugKotlin', 'typecheck'],
    ['./gradlew --stop', undefined],
    ['./gradlew clean', undefined],
    ['./gradlew :app:testClasses', undefined],
    ['./gradlew buildEnvironment', undefined],
    ['./gradlew -x lint build', 'build'],
    ['./gradlew -x test assembleDebug', 'build'],
    ['./gradlew --exclude-task=test assembleDebug', 'build'],
    ['./gradlew :test', 'test'],
    ['./gradlew :build', 'build'],
    ['./gradlew :check', 'test'],
    ['./gradlew test-utils:assemble', 'build'],
    ['./gradlew lint-rules:assemble', 'build'],
  ]
  for (const [command, kind] of kinds) expect([command, findCheck(command)?.kind]).toEqual([command, kind])
})

test('findCheck recognizes RSpec, PHPUnit and Mix test commands', () => {
  for (const command of ['rspec spec', 'bundle exec rspec', 'phpunit', 'vendor/bin/phpunit --filter WidgetTest', 'mix test test/widget_test.exs']) {
    expect(findCheck(command)?.kind).toBe('test')
  }
  for (const command of ['rspec-helpers', 'bundle exec rspec-helpers', 'vendor/bin/phpunit-helper', 'mix test.watch']) {
    expect(findCheck(command)).toBeUndefined()
  }
})

test('gitSteps lists what a command did in git, unless git says it refused', () => {
  expect(gitSteps('cd x && git add -A && git -c user.name=t commit -qm "a; git push" && git push origin main 2>&1 | tail -1', 'main -> main')).toEqual(['commit', 'push'])
  expect(gitSteps('git commit -m a; git -C /w commit -m b; gh pr create --fill', '')).toEqual(['commit', 'commit', 'pr'])
  expect(gitSteps("git commit -F - <<'EOF'\nFix it\n\ngit push\nEOF", '')).toEqual(['commit'])
  expect(gitSteps('echo "git commit" && git commit-tree x && git log --grep commit && gh pr view 3', '')).toEqual([])
  // One way to read each option, or a command with many `-c` would hold the session for seconds.
  const startedAt = performance.now()
  for (const option of ['-c ', '-c -a ', '-c "-a ', "-c '-a ", '-a ']) expect(gitSteps(`git ${option.repeat(2000)}x`, '')).toEqual([])
  expect(performance.now() - startedAt).toBeLessThan(1000)
  // Taking a branch away sends no commit anywhere, and an amended commit is no new one.
  expect(gitSteps('git push origin --delete old && git push -n && git commit --amend --no-edit && git push -q origin fix-n', '')).toEqual(['push'])
  expect(gitSteps('git commit -m a | cat', 'On branch main\nnothing to commit, working tree clean')).toEqual([])
  expect(gitSteps('git push | tail', ' ! [rejected]  main -> main (fetch first)\nerror: failed to push some refs')).toEqual([])
  expect(gitSteps('git push 2>&1 | tail -1', 'Everything up-to-date')).toEqual([])
})

test('findChecks lists every check in command order', () => {
  expect(findChecks('npm run lint && npm test').map(c => c.kind)).toEqual(['lint', 'test'])
  expect(findCheck('npm run lint && npm test')?.part).toBe('npm run lint')
})

test('findCheck recognizes Bazel, Bazelisk and Swift test and build commands', () => {
  for (const [command, kind] of [
    ['bazel test //...', 'test'],
    ['bazelisk test //app:tests', 'test'],
    ['bazel build //app', 'build'],
    ['bazelisk build //app', 'build'],
    ['swift test --parallel', 'test'],
    ['swift build -c release', 'build'],
    ['bazel query //app', undefined],
    ['swift package resolve', undefined],
    ['swift test-helper', undefined],
  ] as const) expect([command, findCheck(command)?.kind]).toEqual([command, kind])
})

test('mask hides secret values', () => {
  expect(mask('curl -H "Authorization: Bearer abc123"')).toBe('curl -H "Authorization: Bearer ***"')
  expect(mask('export AWS_SECRET_ACCESS_KEY=xyz')).toBe('export AWS_SECRET_ACCESS_KEY=***')
  expect(mask('gh auth ghp_abcdefghijklmnopqrstuvwxyz0123456789')).toBe('gh auth ***')
  expect(mask('cat src/token.ts')).toBe('cat src/token.ts')
  expect(mask('fix the token refresh bug')).toBe('fix the token refresh bug')
  expect(mask('the monkey patch breaks the keyboard handler')).toBe('the monkey patch breaks the keyboard handler')
  expect(mask('bearer abc123')).toBe('bearer ***')
  // camelCase and prefixed names.
  expect(mask('PGPASSWORD=hunter2 psql')).toBe('PGPASSWORD=*** psql')
  expect(mask('{"accessToken": "abc123def"}')).toBe('{"accessToken": "***"}')
  expect(mask('clientSecret: s3cr3tvalue')).toBe('clientSecret: ***')
  expect(mask('refreshToken=abc123')).toBe('refreshToken=***')
  expect(mask('maxTokens: 4000')).toBe('maxTokens: 4000')
  expect(mask('PGPASSWORD="my pass" psql')).toBe('PGPASSWORD="***" psql')
  expect(mask('{"clientSecret": "two words here"}')).toBe('{"clientSecret": "***"}')
})

test('mask hides flag secrets, cookies, quoted values with spaces and common key shapes', () => {
  expect(mask('curl -u admin:hunter2 https://x')).toBe('curl -u admin:*** https://x')
  expect(mask('mysql -h db -phunter2 app')).toBe('mysql -h db -p*** app')
  expect(mask('mkdir -p src/app')).toBe('mkdir -p src/app')
  expect(mask('curl -H "Cookie: session=abc; id=1" x')).toBe('curl -H "Cookie: ***" x')
  expect(mask('export API_TOKEN="two words"')).toBe('export API_TOKEN="***"')
  expect(mask('token="abc"')).toBe('token="***"')
  for (const s of ['sk_live_abcdefghijklmnop1234', 'glpat-abcdefghijklmnopqrstu', `AIza${'x'.repeat(35)}`, `npm_${'a'.repeat(36)}`, 'eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.sig'])
    expect(mask(`use ${s} now`)).toBe('use *** now')
})

test('brief masks secrets', () => {
  expect(brief({ command: 'curl -H "Authorization: Bearer abc123" x' })).not.toContain('abc123')
})

test('mask hides tokens in env prefixes and URL credentials', () => {
  expect(mask('GITHUB_TOKEN=ghp_x npm test')).toBe('GITHUB_TOKEN=*** npm test')
  expect(mask('https://bob:hunter2@host/repo')).toBe('https://bob:***@host/repo')
  expect(describe('Bash', { command: 'git push https://x:ghp_abc@github.com/o/r' })).toBe('git push https://x:***@github.com/o/r')
})

test('a fail count an agent quoted from a file is no failed test', () => {
  expect(testsOf('package.json has `"test": "console.log(\'1 failing\')"`.')).toBe(undefined)
  expect(testsOf("The script prints '1 failing' and exits.")).toBe(undefined)
  expect(testsOf('```\n3 failing\n```\nThe file holds a sample report.')).toBe(undefined)
  expect(testsOf("I ran the suite: 2 tests failed, so it isn't done.")).toBe('FAIL')
  expect(failLine('quoted: "1 failing"\n3 failed in tests/a.ts')).toBe('3 failed in tests/a.ts')
})

test('a share never claims 100 % unless it is', () => {
  expect(percent(553_000, 555_000)).toBe('99.6')
  expect(percent(554_999, 555_000)).toBe('99.9')
  expect(percent(555_000, 555_000)).toBe('100')
  expect(percent(1, 3)).toBe('33')
  expect(percent(0, 10)).toBe('0')
})

test('isNewer compares release numbers, not text', () => {
  expect(isNewer('0.17.0', '0.16.0')).toBe(true)
  expect(isNewer('0.16.10', '0.16.9')).toBe(true)
  expect(isNewer('1.0.0', '0.99.99')).toBe(true)
  expect(isNewer('0.16.0', '0.16.0')).toBe(false)
  expect(isNewer('0.15.0', '0.16.0')).toBe(false)
  expect(isNewer('0.17.0', '')).toBe(false)
  expect(isNewer('latest', '0.16.0')).toBe(false)
})

test('testsOf: failures fixed or named as known are no FAIL; a tally or "still" is', () => {
  expect(testsOf('Fixed the 2 failing tests; all 40 tests now pass.')).toBe(undefined)
  expect(testsOf('The 3 failing cases were a stale fixture.')).toBe(undefined)
  expect(testsOf('I fixed 2 failing tests.')).toBe(undefined)
  expect(testsOf('3 passed, 2 failed')).toBe('FAIL')
  expect(testsOf('Tests: 1 failed, 4 passed')).toBe('FAIL')
  expect(testsOf('the 2 failing tests still fail')).toBe('FAIL')
  expect(testsOf('Done, but the 2 tests fail on Windows paths.')).toBe('FAIL')
  expect(testsOf('The suite went from 39 pass / 1 fail (40 tests) to 40 pass / 0 fail.')).toBe(undefined)
  expect(testsOf('It was 296 pass / 2 fail before the change and 298 pass / 0 fail after it.')).toBe(undefined)
  expect(testsOf('The suite went from 3 failed to 1 failed.')).toBe('FAIL')
  expect(testsOf('3 failed in a.test.ts, 0 failed in b.test.ts')).toBe('FAIL')
})

test('outcomeOf counts errors as failures', () => {
  expect(outcomeOf('==== 2 passed, 1 error in 0.12s ====', 'test')).toBe('failed')
  expect(outcomeOf('Found 1 error in a.ts', 'typecheck')).toBe('failed')
  expect(outcomeOf('0 errors, 3 passed', 'test')).toBe('ok')
})


test('outcomeOf does not take jest\'s snapshot line for the tests', () => {
  const jest = 'Test Suites: 1 failed, 1 total\nTests:       2 failed, 5 passed, 7 total\nSnapshots:   3 passed, 3 total\nTime:        1.2 s\nRan all test suites.'
  expect(outcomeOf(jest, 'test')).toBe('failed')
  expect(outcomeOf(jest.replace('2 failed, 5 passed', '7 passed'), 'test')).toBe('ok')
})

test('more runners and wrappers count as a test run', () => {
  for (const command of ["node --test 'tests/web/*.test.mjs'", 'deno test', 'npx playwright test', 'python -m unittest', './gradlew test', 'mvn test', 'dotnet test', 'timeout 60 npm test', 'env CI=1 FOO=2 npm test', 'pnpm -r test', 'npm t']) {
    expect([command, findCheck(command)?.kind]).toEqual([command, 'test'])
  }
  expect(findCheck('node server.js --test')?.kind).toBeUndefined()
  expect(findCheck('env')?.kind).toBeUndefined()
  expect(findCheck('npm run t-shirt-sizes')?.kind).toBeUndefined()
  expect(findCheck('npm run test:unit')?.kind).toBe('test')
})

test('mask hides a docker login password and a token-only URL', () => {
  expect(mask(`docker login -u me -p ${['S3cret', 'Passw0rd'].join('')} registry.io`)).toBe('docker login -u me -p *** registry.io')
  expect(mask(`git clone https://${['abcdef01', '23456789abcd'].join('')}@github.com/o/r.git`)).toBe('git clone https://***@github.com/o/r.git')
  expect(mask('git clone https://git@github.com/o/r.git')).toBe('git clone https://git@github.com/o/r.git')
  expect(mask('docker run -p 8080:80 nginx')).toBe('docker run -p 8080:80 nginx')
})

test('a key that arrives after the count map is full can still grow', () => {
  let counts: Record<string, number> = {}
  for (let i = 0; i < 200; i += 1) counts = bump(bump(counts, `old${i}`), `old${i}`)
  for (let i = 0; i < 5; i += 1) counts = bump(counts, 'new')
  expect(counts.new).toBe(5)
  expect(Object.keys(counts).length).toBe(200)
})
