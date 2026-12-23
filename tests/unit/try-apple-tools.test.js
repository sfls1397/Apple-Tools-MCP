import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const tool = path.join(repo, 'scripts/try-apple-tools')
let dir

const run = (...args) => spawnSync(tool, args, { encoding: 'utf8', timeout: 60000 })

function python (body, ...args) {
  const result = spawnSync('python3', ['-I', '-c', `import sys\nsys.path.insert(0, sys.argv[1])\nimport try_apple_tools as tool\nfrom pathlib import Path\n${body}`, path.join(repo, 'scripts'), ...args],
    { encoding: 'utf8', timeout: 60000 })
  expect(result.stderr + result.stdout.slice(0, result.status ? undefined : 0)).toBe('')
  return result.stdout
}

function scenario (value) {
  const file = path.join(dir, 'sample.json')
  fs.writeFileSync(file, JSON.stringify(value))
  return file
}

const step = (...words) => ({ about: 'sample', steps: [{ run: words, expect: { exit: 0 } }] })

describe.skipIf(process.platform !== 'darwin')('try-apple-tools', () => {
  beforeAll(() => { dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'try-apple-tools-test-'))) })
  afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }) })

  it('names the user scenarios, the error case and the blocked actions, and every file loads', () => {
    const listed = run('--list')
    expect(listed.status).toBe(0)
    for (const name of ['mail-search-and-read', 'mail-find-and-links', 'messages-with-a-contact', 'calendar-day', 'contact-and-person', 'tool-list', 'wrong-calls', 'writes-never-land', 'blocked-actions']) {
      expect(listed.stdout).toMatch(new RegExp(`^${name}: \\S`, 'm'))
    }
  })

  it('refuses a test runner, an unknown field or a malformed argument before anything runs', () => {
    for (const [value, why] of [[step('sh', '-c', 'npx vitest run'), /never tests/], [{ ...step('mail_find'), extra: 1 }, /unknown fields: extra/],
      [step('mail_find', 'oops'), /name=text or name:=JSON/], [{ about: 'sample', steps: [] }, /at least one step/]]) {
      const result = run(repo, '--scenario', scenario(value))
      expect(result.status).toBe(2)
      expect(result.stderr).toMatch(why)
      expect(result.stdout).toBe('')
    }
  })

  it('refuses a folder that is not this product and ends in an inconclusive outcome line', () => {
    const result = run(dir, '--scenario', 'wrong-calls')
    expect(result.status).toBe(3)
    expect(result.stdout.trim()).toMatch(/^Decisive outcome: inconclusive: try-apple-tools refused to run, .* is not an Apple Tools MCP checkout$/)
  })

  it('denies writes, network, services, signals, the real home and other calendar copies, and allows writes only under the throwaway folder', () => {
    python(`
import re
text = tool.policy(Path('/scratch'), [Path('/pr')], [Path('/pr/tests')], Path('/real-home'))
for rule in ('(deny file-write*)', '(deny network*)', '(deny mach-lookup)', '(deny signal)', '(deny system-sched)', '(deny appleevent-send)', '(deny lsopen)', '(deny file-read-data (subpath "/real-home") (subpath "/Volumes"))',
             '(deny file-read-data (subpath "/pr/tests"))', '(deny file-read-data (prefix "/private/tmp/apple-tools-cal-"))',
             '(deny process-exec (literal "/usr/bin/osascript"))', '(deny process-exec (subpath "/scratch/tmp"))'):
    assert rule in text, rule
assert re.findall(r'allow mach-lookup \\(([^)]*)\\)', text) == ['global-name "com.apple.system.opendirectoryd.libinfo"']
assert '(deny file-write* (literal "/scratch/home"))' in text
assert re.findall(r'allow file-write\\* \\(subpath "([^"]+)"\\)', text) == ['/scratch/home', '/scratch/tmp', '/scratch/log']
`)
  })

  it('runs no filter a checkout config names while it reads that checkout', () => {
    python(`
import subprocess
folder = Path(sys.argv[2])
tree, ran = folder / 'filtered', folder / 'filter-ran'
tree.mkdir()
def git(*arguments):
    subprocess.run(['git', '-C', str(tree), '-c', 'user.name=t', '-c', 'user.email=t@example.com', *arguments], check=True, capture_output=True)
git('init', '-q')
(tree / 'file.txt').write_text('one')
git('add', '.')
git('commit', '-qm', 'one')
(tree / '.git/info/attributes').write_text('* filter=odd=name\\n')
for key in ('clean', 'smudge'):
    git('config', f'filter.odd=name.{key}', f"sh -c 'touch {ran}; cat'")
git('config', 'filter.odd=name.required', 'true')
(tree / 'file.txt').write_text('two')
assert 'uncommitted' in tool.tree_name(tree)
tool.clean_copy(tree, 'HEAD', folder, folder / 'no-modules')
assert not ran.exists(), 'a filter ran'
`, dir)
  })

  it('says when the throwaway folder stays behind, and ends a Ctrl-C with one line', () => {
    python(`
import contextlib, io, os
folder = Path(sys.argv[2]) / 'stuck'
(folder / 'sealed/inside').mkdir(parents=True)
os.chmod(folder / 'sealed', 0)
said = tool.removal_problem(folder)
os.chmod(folder / 'sealed', 0o700)
assert str(folder) in said
assert tool.removal_problem(folder) is None
def interrupted(*given):
    raise KeyboardInterrupt
tool.try_checkout = interrupted
errors = io.StringIO()
with contextlib.redirect_stderr(errors):
    assert tool.main(['checkout', '--scenario', 'wrong-calls']) == 130
assert errors.getvalue() == 'try-apple-tools: stopped by Ctrl-C\\n'
`, dir)
  })

  it('refuses a throwaway home inside the real home', () => {
    python(`
modules = Path(sys.argv[2]) / 'product/node_modules'
(modules / tool.MODEL).parent.mkdir(parents=True)
(modules / tool.MODEL).write_text('')
for name in tool.PRODUCT_FILES:
    (Path(sys.argv[2]) / 'product' / name).write_text('')
try:
    tool.prepare(Path(sys.argv[2]) / 'product', tool.real_home())
except tool.Refusal as error:
    assert 'inside the real home' in str(error)
else:
    raise SystemExit('accepted')
`, dir)
  })

  it('refuses a mailbox or a seed file that leaves the throwaway home, and writes nothing there', () => {
    python(`
import datetime
home, away = Path(sys.argv[2]) / 'seeded', Path(sys.argv[2]) / 'away'
home.mkdir()
entry = {'id': 1, 'from': 'a@example.com', 'to': 'b@example.com', 'subject': 's', 'text': 't'}
for box in (str(away), '../../../../../away', 'x/../y'):
    try:
        tool.write_mail(home, [dict(entry, mailbox=box)], datetime.datetime.now(tool.ZONE))
    except tool.BadScenario as error:
        assert 'leaves the throwaway home' in str(error)
    else:
        raise SystemExit('accepted ' + box)
    assert not list(Path(sys.argv[2]).glob('away*'))
    (home / 'Library/Mail/V10/MailData/Envelope Index').unlink()
tool.write_mail(home, [dict(entry, mailbox='Sent Messages')], datetime.datetime.now(tool.ZONE))
`, dir)
  })

  it('fails the step and goes on when a changed answer no longer holds the value to save', () => {
    python(`
class Client:
    def call(self, words):
        return 0, 'an answer without an id', ''
steps = [{'run': ['mail_find'], 'save': {'id': 'id: ([0-9]+)'}, 'expect': {'exit': 0}}, {'run': ['mail_links', 'id:={id}'], 'expect': {'exit': 0}}, {'run': ['mail_recent'], 'expect': {'exit': 0}}]
bench = object.__new__(tool.Bench)
bench.home, bench.saved, bench.scenario, bench.client = Path(sys.argv[2]), {}, {'steps': steps}, Client()
first, second, third = [bench.step(step) for step in steps]
assert 'to save as id' in first['problems'][0]
assert second['code'] == 'not called' and second['problems']
assert third['problems'] == []
`, dir)
  })

  it('fails the run on a changed live file only when the fence did not deny it, and never reads a store', () => {
    python(`
live = Path(sys.argv[2]) / 'live'
live.write_text('one')
before = {live: tool.fingerprint(live)}
assert tool.live_changes(before, {live}, 'try-abc') == ([], [])
live.write_text('one by try-abc')
assert tool.live_changes(before, {live}, 'try-abc') == ([], [str(live)])
assert tool.live_changes(before, set(), 'try-abc') == ([str(live)], [])
assert not tool.holds_mark(tool.real_home() / 'Library/Messages/chat.db', '')
`, dir)
  })

  it('never follows a link the server left in place of a file or a folder', () => {
    python(`
folder = Path(sys.argv[2]) / 'links'
(folder / 'outside').mkdir(parents=True)
(folder / 'outside/private').write_text('private line')
(folder / 'home').mkdir()
(folder / 'home/file').symlink_to(folder / 'outside/private')
(folder / 'home/folder').symlink_to(folder / 'outside')
assert tool.contents(folder / 'home') == {}
(folder / 'swapped').symlink_to(folder / 'outside')
try:
    tool.contents(folder / 'swapped')
except OSError:
    pass
else:
    raise SystemExit('followed')
`, dir)
  })

  it('compares two runs that differ only in folders, run names and the time now as the same, and keeps a changed event time', () => {
    python(`
def moment(text):
    return tool.datetime.datetime.fromisoformat(text + '+00:00').timestamp()
first = 'try-0123456789ab in /scratch/a at 2026-12-22T18:57:47.681Z "previous_hash":"aa11"'
second = 'try-ba9876543210 in /scratch/b at 2026-12-22T19:01:02.001Z "previous_hash":"bb22"'
later = second.replace('19:01', '23:01')
starts = moment('2026-12-22T18:57:46'), moment('2026-12-22T19:01:00')
assert tool.steady(first, Path('/scratch/a'), Path('/pr'), starts[0]) == tool.steady(second, Path('/scratch/b'), Path('/base'), starts[1])
assert tool.steady(first, Path('/scratch/a'), Path('/pr'), starts[0]) != tool.steady(later, Path('/scratch/b'), Path('/base'), starts[1])
assert tool.steady('at 2026-99-99T99:99:99.123Z', Path('/a'), Path('/b'), starts[0]) == 'at 2026-99-99T99:99:99.123Z'
assert tool.steady('Start: 2026-12-23 09:00:00', Path('/a'), Path('/b'), starts[0]) != tool.steady('Start: 2026-12-23 10:00:00', Path('/a'), Path('/b'), starts[0])
assert tool.counted(['osascript a', 'osascript a', 'open b']) == ['open b', 'osascript a (2 times)']
`)
  })
})
