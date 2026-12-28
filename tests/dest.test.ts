import { expect, test } from 'claude-code/testing'

import { destinationsOf } from '../hooks/dest'

const bash = (command: string) => destinationsOf('Bash', { command }).map(d => `${d.kind} ${d.name ?? '?'}`)
const CASES: Record<string, [string, string[]][]> = {
  'ssh and copies': [
    ['ssh -i ~/.ssh/k -p 2222 admin@web2 uptime', ['ssh admin@web2']],
    ['ssh ssh://admin@web2:2222', ['ssh admin@web2']],
    ['ssh web2 "psql -h db1 -c \'select 1\'"', ['ssh web2']],
    ['sshpass -p hunter2 ssh root@10.0.0.4 ls', ['ssh root@10.0.0.4']],
    ['scp a.txt web2:/tmp/', ['ssh web2']],
    ['rsync -a src/ dst/', []],
    ['ssh -V', []],
    ['ssh $HOST ls', ['ssh ?']],
  ],
  'network devices': [
    ['ssh admin@10.0.0.1 "show running-config"', ['net admin@10.0.0.1']],
    ['snmpwalk -v2c -c s3cretcomm 10.0.0.1 system', ['net 10.0.0.1']],
    ['snmpwalk -v2c -Cc -c s3cretcomm 10.0.0.1 1.3.6.1', ['net 10.0.0.1']],
    ['snmpget -v3 -e 0x80001f88 -u me 10.0.0.1 1.3.6.1', ['net 10.0.0.1']],
    ['snmpget -v3 -3k 0xdeadbeef -3m 0xcafe -u me 10.0.0.1 1.3.6.1', ['net 10.0.0.1']],
    ['snmpget -v2c -Z s3cretcomm 10.0.0.1 1.3.6.1', ['net ?']],
  ],
  databases: [
    ['psql -h shop-db1 -U app shop', ['db shop-db1']],
    ['psql --host=shop-db1', ['db shop-db1']],
    ['PGHOST=shop-db1 psql shop', ['db shop-db1']],
    ['psql "postgres://app:hunter2@shop-db1:5432/shop?sslmode=require"', ['db shop-db1']],
    ['psql "$DATABASE_URL"', ['db ?']],
    ['psql postgres://admin:S3cr@et/9x@db1/app', ['db ?']],
    ['psql postgres://admin:12/3@db1/app', ['db ?']],
    ['psql shop', ['db ?']],
    ['psql --version', []],
    ['mysql -hshop-db2 -phunter2', ['db shop-db2']],
    ['redis-cli -h cache1 ping', ['db cache1']],
    ['mongosh mongodb+srv://u:p@cluster0.example.net/x', ['db cluster0.example.net']],
  ],
  clusters: [
    ['kubectl --context prod get pods', ['k8s prod']],
    ['helm upgrade web ./c --kube-context=prod', ['k8s prod']],
    ['kubectl get pods', ['k8s ?']],
    ['kubectl config get-contexts', []],
    ['helm template ./c', []],
  ],
  web: [
    ['curl -s -H "Origin: https://a.example" https://u:p@api.example.com/v1?token=x', ['web api.example.com']],
    ['curl -e https://ref.example http://localhost:3000/health', ['web localhost:3000']],
    ['curl "$URL"', ['web ?']],
    ['curl https://admin:1234/5@host/x', ['web ?']],
    ['curl https://admin:1234/@host/x', ['web ?']],
    ['curl https://user:p@ss/@host/x', ['web ?']],
    ['curl https://medium.com/@user', ['web medium.com']],
    ['curl http://localhost:3000/@vite/client', ['web localhost:3000']],
    ['gh pr list', ['web github.com']],
  ],
  git: [
    ['git -C repo push origin main', ['git origin']],
    ['git clone git@github.com:codenotary/x.git', ['git github.com']],
    ['git push', ['git ?']],
    ['git clone https://admin:12/3@host/x', ['git ?']],
    ['git clone ../other', []],
    ['git status', []],
  ],
  'only what runs': [
    ['echo "ssh prod"; grep -rn curl .', []],
    ["cat > notes.md <<'EOF'\nssh prod\ncurl https://x.example\nEOF", []],
    ['git commit -m "fix: ssh prod && curl https://x.example"', []],
    ['ls # ssh prod', []],
    ["cat > x.md <<'END-OF-FILE'\nssh prod\nEND-OF-FILE\nssh web2 ls", ['ssh web2']],
    ['cat <<EOF-1\nssh prod\nEOF-1\npsql -h db1', ['db db1']],
    ["ssh web2 'python3 - <<\"E\"\nprint(1)\nE'", ['ssh web2']],
    ["git commit -m \"$(cat <<'EOF'\nit's done (ssh prod\nEOF\n)\" && ssh web2 ls", ['ssh web2']],
    ["ssh web2 bash <<EOF && curl https://api.example.com\nssh prod\nEOF\nssh web3 ls", ['ssh web2', 'web api.example.com', 'ssh web3']],
    ['V=$(curl -s https://api.example.com/v)', ['web api.example.com']],
    ['for h in a b; do ssh $h uptime; done', ['ssh ?']],
    ['cd x && sudo -u deploy timeout 5 ssh web2 ls | tee out', ['ssh web2']],
    ['ssh web2 a; ssh web2 b; ssh web3 c', ['ssh web2', 'ssh web3']],
    ['ssh "unclosed', []],
    ['npm test', []],
  ],
}

for (const [group, cases] of Object.entries(CASES)) {
  test(`destinations: ${group}`, () => {
    for (const [command, want] of cases) expect([command, bash(command)]).toEqual([command, want])
  })
}

test('other tools name their own destination', () => {
  expect(destinationsOf('WebFetch', { url: 'https://docs.example.com/a?b=c' })).toEqual([{ kind: 'web', name: 'docs.example.com', source: 'command' }])
  expect(destinationsOf('mcp__github__get_issue', {})).toEqual([{ kind: 'mcp', name: 'github', source: 'command' }])
  expect(destinationsOf('Read', { file_path: '/etc/hosts' })).toEqual([])
  expect(destinationsOf('Bash', {})).toEqual([])
})

test('a hostile command stays cheap and bounded', () => {
  expect(bash(`ssh web2 bash <<'E'\n${'x'.repeat(300_000)}\nE`)).toEqual(['ssh web2'])
  const many = Array.from({ length: 50 }, (_, i) => `ssh h${i} ls`).join('; ')
  expect(destinationsOf('Bash', { command: many })).toHaveLength(8)
  expect(destinationsOf('Bash', { command: `ssh ${'a'.repeat(500)}` })[0]!.name!.length).toBeLessThanOrEqual(60)
  const start = Date.now()
  destinationsOf('Bash', { command: '$('.repeat(200_000) })
  for (const word of ['! ', 'env ', 'sudo ', 'A=1 ']) destinationsOf('Bash', { command: word.repeat(100_000 / word.length) })
  expect(Date.now() - start).toBeLessThan(2000)
})
