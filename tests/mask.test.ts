import { expect, test } from 'claude-code/testing'

import { brief, hasSecret, mask } from '../hooks/format'

test('mask hides JSON-quoted secret keys', () => {
  expect(mask('{"password": "hunter2"}')).toBe('{"password": "***"}')
  expect(mask('{"token":"abcd1234"}')).toBe('{"token":"***"}')
  expect(mask('"aws_secret_access_key": "wJalrXUtnFEMI/K7MDENG"')).toBe('"aws_secret_access_key": "***"')
})

test('mask hides the token after an Authorization token scheme', () => {
  expect(mask('Authorization: token gho_16C7e42F292c6912E7710c838347Ae178B4a')).toBe('Authorization: token ***')
})

test('mask hides known token shapes', () => {
  for (const s of ['gho_16C7e42F292c6912E7710c838347Ae178B4a', 'ghs_abcdefghijklmnopqrstuvwx', 'hf_abcdefghijklmnopqrstuvwxyz', 'xoxa-1234567890-abc', 'xoxs-1234567890-abc', 'xapp-1-A0123-4567', 'whsec_abcdefghijklmnopqrstuvwxyz', 'ya29.a0AfH6SMBabcdefghijklmnop'])
    expect(mask(`x ${s} y`)).toBe('x *** y')
  expect(mask('curl https://hooks.slack.com/services/T0000/B0000/XXXXXXXX')).toBe('curl https://***')
})

test('mask hides signatures but not signals', () => {
  expect(mask('https://b.s3.amazonaws.com/f?X-Amz-Signature=abc123def&x=1')).toBe('https://b.s3.amazonaws.com/f?X-Amz-Signature=***&x=1')
  expect(mask('https://a.blob.core.windows.net/c?sv=2020&sig=abc%2Bdef')).toBe('https://a.blob.core.windows.net/c?sv=2020&sig=***')
  expect(mask('kill signal 9 sent')).toBe('kill signal 9 sent')
})

test('mask hides a whole PEM private key', () => {
  const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA\nabcdef\n-----END RSA PRIVATE KEY-----\ndone'
  expect(mask(pem)).toBe('-----BEGIN RSA PRIVATE KEY-----***\ndone')
  expect(mask('-----BEGIN PRIVATE KEY-----\nMIIEcut')).toBe('-----BEGIN PRIVATE KEY-----***')
})

test('mask hides password flags', () => {
  expect(mask('sshpass -p hunter2 ssh host')).toBe('sshpass -p *** ssh host')
  expect(mask('redis-cli -h db -a hunter2 ping')).toBe('redis-cli -h db -a *** ping')
  expect(mask('tool --password hunter2 run')).toBe('tool --password *** run')
  expect(mask('tool --password=hunter2 run')).toBe('tool --password=*** run')
})

test('mask on a long secret-ish line stays fast', () => {
  const s = `${'-----BEGIN '.repeat(5000)}${'token '.repeat(20_000)}${'a'.repeat(50_000)}`
  const t = performance.now()
  mask(s)
  brief({ command: s })
  mask(`${'key'.repeat(14)}: `.repeat(180))
  expect(performance.now() - t).toBeLessThan(500)
})

test('mask hides pass, passphrase, credentials, private keys and a bare bearer token', () => {
  expect(mask('privateKey: abcdef123')).toBe('privateKey: ***')
  expect(mask('DB_PASS=hunter2')).toBe('DB_PASS=***')
  expect(mask('export PASS=hunter2')).toBe('export PASS=***')
  expect(mask('passphrase=hunter2xx')).toBe('passphrase=***')
  expect(mask('credentials=abc123')).toBe('credentials=***')
  expect(mask('curl -H "Bearer abcdefghijkl"')).toBe('curl -H "Bearer ***"')
  expect(mask('passes: 3')).toBe('passes: 3')
  expect(mask('maxTokens: 4000')).toBe('maxTokens: 4000')
})


test('hasSecret takes a literal secret and leaves references, wildcards and plain words', () => {
  // Fake values, joined here so the source holds nothing a secret scanner takes for a key.
  const fake = (...parts: string[]) => parts.join('')
  expect(hasSecret(`Bash(curl -H "Authorization: ${fake('Bea', 'rer abc123', 'def456ghi789')}" https://example.com)`)).toBe(true)
  expect(hasSecret(`Bash(curl -H "X-Api-Key: ${fake('9f8e7d6c', '5b4a3210ffee')}" https://example.com)`)).toBe(true)
  expect(hasSecret(`Bash(OPENAI_API_KEY=${fake('sk-', 'proj-abcdefgh', 'ijklmnop1234')} npm test)`)).toBe(true)
  expect(hasSecret('Bash(git clone https://user:pw@example.com/repo.git)')).toBe(true)
  expect(hasSecret('Bash(gh auth token:*)')).toBe(false)
  expect(hasSecret('Bash(export API_KEY=$FOO)')).toBe(false)
  expect(hasSecret('Bash(curl -H "Authorization: Bearer $TOKEN" https://example.com)')).toBe(false)
  expect(hasSecret('Bash(npm run token-refresh:*)')).toBe(false)
  expect(hasSecret('MAX_THINKING_TOKENS=31999')).toBe(false)
  expect(hasSecret('KEY_FILE=/home/me/keys/service-account-2024.json')).toBe(false)
  expect(hasSecret('Bash(export SSL_KEY_PATH=~/ssl/private/server2024.pem)')).toBe(false)
  expect(hasSecret('echo use Bearer authentication here')).toBe(false)
  expect(hasSecret('Bash(git clone https://user:$PW@example.com/repo.git)')).toBe(false)
  expect(hasSecret('Bash(git clone https://myorganizationname@dev.azure.com/myorganizationname/p/_git/r)')).toBe(false)
  expect(hasSecret(`Bash(git clone https://${fake('ghp12345', '67890abcdefghij')}@github.com/o/r.git)`)).toBe(true)
})

test('a secret name whose value is another secret name masks that one\'s value', () => {
  for (const s of ['secrets:\n  token: hunterabc (unknown)', 'credentials:\n  accessToken: hunterabc', 'token: token: hunterabc', 'secrets:\n  db_password: "hunter abc" x', 'password: token="hunter abc"', '"secret": "token": "hunter abc"']) {
    expect(mask(s)).not.toMatch(/hunter|abc/)
  }
  expect(mask('secrets:\n  token: hunter1\n  password: hunter2\nname: x')).not.toContain('hunter')
  expect(mask(`secrets: token: "one"DB_PASS='hunter two'`)).not.toContain('hunter')
  for (const t of ['secrets:\n  db_credentials: {password: "hunter two"}', 'secrets:\n  token:\n  app.password: "hunter two"', 'secrets:\n  api_key:\n  spring.datasource.password: hunterabc', 'secrets:\n  token:\n  x.sig: hunterabc', 'password: secret: "token": "hunter two"', 'credentials:\n  authorization: Basic hunterabc1', 'clientSecrets:\n  dbPassword: ab&hunter2']) {
    expect(mask(t)).not.toContain('hunter')
  }
  expect(mask('password: secret:')).toBe('password: ***')
})

test('a quoted value is masked whole: long, with the other quote or an escaped one in it, or never closed', () => {
  expect(mask(`password="${'ab '.repeat(200)}" x`)).toBe('password="***" x')
  expect(mask('password="it\'s mine" x')).toBe('password="***" x')
  expect(mask('DB_PASS=\'say "hi" now\' x')).toBe("DB_PASS='***' x")
  // `\\"` may be part of the value or its end, so the rest of the line goes.
  for (const s of ['password="one\\"two three" x', 'password="one\\"two three', 'password="C:\\" token="two three" x', "password='one\\' token='two three' x"]) {
    expect(mask(s)).toMatch(/^password=["']\*\*\*$/)
  }
  expect(mask('password="secret: one two three" x')).toBe('password="***" x')
  expect(mask('{"token":"","name":"x"}')).toBe('{"token":"","name":"x"}')
  expect(mask('password="hunter two\nnext line')).toBe('password="***\nnext line')
  // The quote closes the search pattern here, it opens no value.
  expect(mask("grep 'token:' src/a.ts | wc -l")).toBe("grep 'token:' src/a.ts | wc -l")
})

test('a quote that closes a search pattern does not uncover the secret after it', () => {
  expect(mask(`grep 'token:' "$F" | login --password 'hunter two'`)).toBe(`grep 'token:' "$F" | login --password '***'`)
  expect(mask(`rg 'api_key:' src "x" ; DB_PASS='hunter two'`)).toBe(`rg 'api_key:' src "x" ; DB_PASS='***'`)
  for (const s of [`grep -rn 'password="' src/ ; mysql --password="hunter two"`, `rg "token: '" src && DB_PASS='hunter two' x`, `rg "token='[a-z]+" "$F" && TOKEN='hunter two' x`]) expect(mask(s)).not.toContain('hunter')
  expect(mask(`grep -rn 'password="' src/`)).toBe(`grep -rn 'password="' src/`)
  expect(hasSecret(`DB_PASSWORD=${['mysecret4f9', 'a8c7d'].join('')} "$HOST"`)).toBe(true)
  expect(mask('copy --token-file "C:\\keys\\" --password "hunter two" x')).not.toContain('hunter')
  expect(hasSecret(`Bash(grep 'token:' "$F" && DB_PASS='${['hunter4f9', 'a8c7d'].join('')}')`)).toBe(true)
})

test('a value in escaped quotes is masked, inside a double-quoted string', () => {
  expect(mask('curl -d "{\\"password\\": \\"hunter two\\", \\"user\\": \\"joe\\"}" x')).toBe('curl -d "{\\"password\\": \\"***\\", \\"user\\": \\"joe\\"}" x')
  for (const sep of ['=', ' ']) expect(mask(`bash -c "tool --password${sep}\\"hunter two\\" -x"`)).toMatch(/^bash -c "tool --password[= ]\*\*\*[^a-z]* -x"$/)
  expect(mask('"{\\\\\\"accessToken\\\\\\": \\\\\\"hunter two\\\\\\"}"')).toBe('"{\\\\\\"accessToken\\\\\\": \\\\\\"***\\\\\\"}"')
  expect(mask('"{\\"token\\": \\"one\\\\\\"two three\\"} x"')).not.toMatch(/one|two/)
  expect(mask('"{\\"token\\": \\"hunter two')).toBe('"{\\"token\\": \\"***')
  for (const s of ['echo "tests passed \\"all of them\\""', '"{\\"token\\": \\"\\", \\"name\\": \\"x\\"}"', '"{\\"sortKey\\": 1, \\"name\\": \\"x\\"}"']) expect(mask(s)).toBe(s)
  expect(hasSecret(`curl -d "{\\"password\\": \\"${['hunter4f9', 'a8c7d'].join('')}\\"}"`)).toBe(true)
  // An escaped quote inside the value never ends it, also with an apostrophe after it.
  for (const s of ['"{\\"token\\": \\"one\\\\\\"two it\'s three\\"} x"', '"{\\"token\\": \\"one\\\\\\"two three']) expect(mask(s)).not.toMatch(/one|two|three/)
  // The outer string ends before the value does: what comes after must not be paired with it.
  expect(mask('grep "token=\\"x" f; DB_PASS="hunter two" sh -c "echo \\"a\\""')).not.toContain('hunter')
  expect(mask('echo "token=\\"x"; sh -c "y \\"DB_PASS=hunter2"')).not.toContain('hunter')
  expect(hasSecret('sh -c "KEY_FILE=\\"/etc/ssl/server2024.pem\\" run"')).toBe(false)
})
