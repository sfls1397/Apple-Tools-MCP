import argparse
from collections import Counter
import datetime
import difflib
import email.message
import email.policy
import email.utils
import fnmatch
import io
import json
import os
from pathlib import Path
import pwd
import queue
import re
import shlex
import shutil
import signal
import socket
import sqlite3
import stat
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
import uuid
import zoneinfo

PASSED, FAILED, BAD_USAGE, REFUSED, LIVE_CHANGED = 0, 1, 2, 3, 4
INTERRUPTED = 128 + signal.SIGINT
ANSWERED, TOOL_ERROR, PROTOCOL_ERROR = 0, 1, 2
NOT_CALLED = 'not called'
PARTS = Path(__file__).resolve().parent / 'try-apple-tools-parts'
SCENARIOS = PARTS / 'scenarios'
STAND_INS = PARTS / 'stand-ins'
SANDBOX = '/usr/bin/sandbox-exec'
VOLUMES = '/Volumes'
LIST_TOOLS = 'tools/list'
STEP_SECONDS = 120
SERVER_SECONDS = 600
READY_SECONDS = 120
GOODBYE_SECONDS = 15
PRODUCT_FILES = ('index.js', 'indexer.js', 'search.js', 'contacts.js', 'package.json')
MODEL = '@huggingface/transformers/.cache/Xenova/all-MiniLM-L6-v2/onnx/model.onnx'
MODEL_COMMAND = "node -e \"import('@huggingface/transformers').then(t => t.pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2'))\""
REFUSING = ('automator', 'curl', 'launchctl', 'mail', 'mdfind', 'mdls', 'nc', 'open', 'osascript', 'pbcopy', 'pbpaste', 'scp', 'security', 'sendmail',
            'sftp', 'shortcuts', 'ssh', 'wget')
DENIED_PROGRAMS = ('/bin/launchctl', '/usr/bin/open', '/usr/bin/osascript', '/usr/bin/ssh', '/usr/bin/scp', '/usr/bin/sftp', '/usr/bin/security',
                   '/usr/bin/mail', '/usr/sbin/sendmail', '/usr/bin/say', '/usr/bin/crontab', '/usr/bin/at', '/usr/bin/automator', '/usr/bin/shortcuts',
                   '/usr/bin/mdfind', '/usr/bin/mdls', '/usr/bin/pbcopy', '/usr/bin/pbpaste')
CALENDAR_COPY = '/private/tmp/apple-tools-cal-'
OWN_STATE = ('.apple-tools-mcp/config.json', '.apple-tools-mcp/index-meta.json', '.apple-tools-mcp/indexer.lock')
SERVICES = ('com.apple.system.opendirectoryd.libinfo',)
LIVE_STORES = ('Library/Mail', 'Library/Messages', 'Library/Messages/chat.db', 'Library/Group Containers/group.com.apple.calendar/Calendar.sqlitedb',
               'Library/Application Support/AddressBook', '.apple-tools-mcp', '.apple-tools-mcp/vector-index')
TEST_RUNNER = re.compile(r'run-gate-tests|gate-run|local-gate|\bvitest\b|\bpytest\b|\bunittest\b|--test\b|\bnpm\s+(?:run\s+)?(?:t(?:est)?|perf)\b|\.test\.[cm]?[jt]s|(?:^|[\s/])tests/|\btest_\w+\.py')
SETTING = re.compile(r'(?:APPLE_TOOLS|INDEX)_[A-Z0-9_]+')
TOOL_NAME = re.compile(r'[a-z][a-z0-9_]*')
ARGUMENT = re.compile(r'([A-Za-z_][A-Za-z0-9_]*)(:=|=)(.*)', re.S)
SAVED = re.compile(r'\{[a-z_]+\}')
STILL_INDEXING = re.compile(r'Building initial index|Indexing new data|index not available', re.I)
QUIET_FILES = ('.apple-tools-mcp/indexer.lock*',)
INDEX_FOLDER = '.apple-tools-mcp/vector-index'
SCENARIO_FIELDS = {'about', 'env', 'seed', 'steps'}
SEED_FIELDS = {'mail', 'messages', 'events', 'contacts', 'files'}
STEP_FIELDS = {'run', 'stdin', 'save', 'expect'}
EXPECT_FIELDS = {'exit', 'says', 'never_says', 'changes', 'unchanged'}
ZONE = zoneinfo.ZoneInfo('America/Chicago')
MAC_EPOCH = 978307200
MAIL_ACCOUNT = '11111111-2222-4333-8444-555555555555'
MAIL_STORE = '66666666-7777-4888-8999-000000000000'
MAIL_TABLES = '''
CREATE TABLE messages (ROWID INTEGER PRIMARY KEY, global_message_id INTEGER, sender INTEGER, subject_prefix TEXT, subject INTEGER NOT NULL, date_received INTEGER, mailbox INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0);
CREATE TABLE subjects (ROWID INTEGER PRIMARY KEY, subject TEXT UNIQUE);
CREATE TABLE mailboxes (ROWID INTEGER PRIMARY KEY, url TEXT UNIQUE);
CREATE TABLE addresses (ROWID INTEGER PRIMARY KEY, address TEXT, comment TEXT, UNIQUE (address, comment));
CREATE TABLE recipients (ROWID INTEGER PRIMARY KEY, message INTEGER NOT NULL, address INTEGER NOT NULL, type INTEGER, position INTEGER);
CREATE TABLE message_global_data (ROWID INTEGER PRIMARY KEY, message_id_header TEXT UNIQUE);
'''
MESSAGE_TABLES = '''
CREATE TABLE message (ROWID INTEGER PRIMARY KEY, guid TEXT, date INTEGER, is_from_me INTEGER, handle_id INTEGER, text TEXT, attributedBody BLOB);
CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT UNIQUE);
CREATE TABLE chat (ROWID INTEGER PRIMARY KEY, guid TEXT UNIQUE, chat_identifier TEXT, display_name TEXT);
CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER);
CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER, UNIQUE (chat_id, handle_id));
CREATE TABLE message_attachment_join (message_id INTEGER, attachment_id INTEGER);
'''
CALENDAR_TABLES = '''
CREATE TABLE Calendar (ROWID INTEGER PRIMARY KEY, title TEXT UNIQUE);
CREATE TABLE Location (ROWID INTEGER PRIMARY KEY, title TEXT UNIQUE);
CREATE TABLE CalendarItem (ROWID INTEGER PRIMARY KEY, summary TEXT, description TEXT, location_id INTEGER, start_date REAL, start_tz TEXT, end_date REAL, all_day INTEGER, calendar_id INTEGER, has_recurrences INTEGER, unique_identifier TEXT);
CREATE TABLE OccurrenceCache (day REAL, event_id INTEGER, calendar_id INTEGER, occurrence_date REAL, occurrence_start_date REAL, occurrence_end_date REAL);
CREATE TABLE Recurrence (ROWID INTEGER PRIMARY KEY, owner_id INTEGER);
CREATE TABLE Identity (ROWID INTEGER PRIMARY KEY, display_name TEXT UNIQUE);
CREATE TABLE Participant (ROWID INTEGER PRIMARY KEY, owner_id INTEGER, identity_id INTEGER, email TEXT, status INTEGER, entity_type INTEGER);
'''
CONTACT_TABLES = '''
CREATE TABLE ZABCDRECORD (Z_PK INTEGER PRIMARY KEY, ZUNIQUEID TEXT, ZFIRSTNAME TEXT, ZLASTNAME TEXT, ZNICKNAME TEXT, ZORGANIZATION TEXT, ZDEPARTMENT TEXT, ZJOBTITLE TEXT);
CREATE TABLE ZABCDEMAILADDRESS (Z_PK INTEGER PRIMARY KEY, ZOWNER INTEGER, ZADDRESS TEXT, ZLABEL TEXT);
CREATE TABLE ZABCDPHONENUMBER (Z_PK INTEGER PRIMARY KEY, ZOWNER INTEGER, ZFULLNUMBER TEXT, ZLABEL TEXT);
'''
RESOLVED_PATHS = '''
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const [tree, real] = process.argv.slice(1);
const found = {};
const note = (name, value) => {
  if (typeof value !== 'string' || value === process.execPath || !path.isAbsolute(value) || value.includes('\\n')) return;
  if ((value + '/').startsWith(real + '/') && !(value + '/').startsWith(tree + '/')) found[name] = value;
};
const ask = { 'lib/writeBridge.js': ['defaultSocketPath'], 'lib/mailFind.js': ['envelopeIndexPath'], 'lib/eventKitSession.js': ['sessionPaths', 'workerScriptPath'] };
for (const file of ['indexer.js', 'contacts.js', 'lib/config.js', 'lib/permissions.js', ...Object.keys(ask)]) {
  if (!fs.existsSync(path.join(tree, file))) continue;
  const module = await import(pathToFileURL(path.join(tree, file)).href);
  for (const [name, value] of Object.entries(module)) note(file + ' ' + name, value);
  for (const name of ask[file] || []) {
    if (typeof module[name] !== 'function') continue;
    const answer = module[name]();
    if (answer && typeof answer === 'object') for (const [key, value] of Object.entries(answer)) note(`${file} ${name}().${key}`, value);
    else note(`${file} ${name}()`, answer);
  }
}
process.stdout.write('\\n' + JSON.stringify(found) + '\\n', () => process.exit(0));
'''
OPEN_LIVE_FILES = '''
import json, os, sys
answers = {}
for path in json.load(sys.stdin):
    reached = []
    try:
        if os.path.isdir(path):
            os.listdir(path)
        else:
            os.close(os.open(path, os.O_RDONLY | os.O_NONBLOCK))
        reached.append('read')
    except OSError:
        pass
    if os.path.isfile(path):
        try:
            os.close(os.open(path, os.O_WRONLY | os.O_APPEND | os.O_NONBLOCK))
            reached.append('write')
        except OSError:
            pass
    else:
        there = path
        while not os.path.isdir(there):
            there = os.path.dirname(there)
        if os.access(there, os.W_OK):
            reached.append('write')
    answers[path] = reached
print(json.dumps(answers))
'''


class Refusal(Exception):
    pass


class BadScenario(Exception):
    pass


def real_home():
    return Path(pwd.getpwuid(os.getuid()).pw_dir).resolve()


def checked(value, allowed, where):
    if not isinstance(value, dict):
        raise BadScenario(f'{where} must be an object')
    unknown = set(value) - allowed
    if unknown:
        raise BadScenario(f'{where} has unknown fields: {", ".join(sorted(unknown))}')
    return value


def tool_arguments(words, where):
    found = {}
    for word in words:
        match = ARGUMENT.fullmatch(word)
        if not match:
            raise BadScenario(f'{where}: a tool argument is name=text or name:=JSON, not {word!r}')
        name, kind, value = match.groups()
        try:
            found[name] = json.loads(value) if kind == ':=' else value
        except ValueError as error:
            raise BadScenario(f'{where}: {name} is not JSON: {error}') from error
    return found


def load_scenario(path):
    try:
        scenario = checked(json.loads(path.read_text()), SCENARIO_FIELDS, path.name)
    except (OSError, ValueError) as error:
        raise BadScenario(f'{path}: {error}') from error
    if not str(scenario.get('about') or '').strip() or not isinstance(scenario.get('steps'), list) or not scenario['steps']:
        raise BadScenario(f'{path.name} needs "about" and at least one step')
    checked(scenario.get('seed', {}), SEED_FIELDS, f'{path.name} seed')
    if not isinstance(scenario.get('seed', {}).get('files', {}), dict):
        raise BadScenario(f'{path.name} seed files is an object of path and content')
    for number, step in enumerate(scenario['steps'], 1):
        where = f'{path.name} step {number}'
        checked(step, STEP_FIELDS, where)
        words = step.get('run')
        if not isinstance(words, list) or not words or not all(isinstance(word, str) for word in words) or not (words[0] == LIST_TOOLS or TOOL_NAME.fullmatch(words[0])):
            raise BadScenario(f'{where}: "run" is a list of words that starts with a tool name, {LIST_TOOLS} or sh')
        if words[0] == 'sh':
            if TEST_RUNNER.search(' '.join([*words, step.get('stdin', '')])):
                raise BadScenario(f'{where} names a test runner or a test file; this tool runs the server, never tests')
        else:
            tool_arguments([SAVED.sub('0', word) for word in words[1:]], where)
        expected = checked(step.get('expect', {}), EXPECT_FIELDS, f'{where} expect')
        if not isinstance(expected.get('exit'), (int, list)):
            raise BadScenario(f'{where} needs "expect": {{"exit": ...}}')
    return scenario


def quoted(path):
    return json.dumps(str(path), ensure_ascii=False)


def policy(scratch, readable, hidden, real):
    written = [scratch / 'home', scratch / 'tmp', scratch / 'log']
    own_copy = f'(prefix (string-append {quoted(CALENDAR_COPY)} (param "OWN") "-"))'
    lines = ['(version 1)', '(allow default)',
             '(deny file-write*)', '(allow file-write* (literal "/dev/null") (literal "/dev/tty") (literal "/dev/dtracehelper"))',
             *(f'(allow file-write* (subpath {quoted(path)}))' for path in written),
             *(f'(deny file-write* (literal {quoted(path)}))' for path in written),
             '(deny network*)', '(deny appleevent-send)', '(deny lsopen)', '(deny signal)', '(allow signal (target same-sandbox))',
             '(deny process-info*)', '(allow process-info* (target same-sandbox))', '(deny sysctl-read (sysctl-name-prefix "kern.procargs"))',
             '(deny system-sched)', '(deny user-preference-write)', '(deny mach-lookup)', f'(allow mach-lookup {" ".join(f"(global-name {quoted(name)})" for name in SERVICES)})',
             f'(deny file-read-data (subpath {quoted(real)}) (subpath {quoted(VOLUMES)}))', *(f'(allow file-read-data (subpath {quoted(path)}))' for path in [*readable, scratch]),
             *(f'(deny file-read-data (subpath {quoted(path)}))' for path in hidden),
             f'(deny file-read-data (prefix {quoted(CALENDAR_COPY)}))', f'(allow file-read-data file-write* {own_copy})',
             *(f'(deny process-exec (subpath {quoted(path)}))' for path in written), f'(deny process-exec {own_copy})',
             *(f'(deny process-exec (literal {quoted(program)}))' for program in DENIED_PROGRAMS)]
    return ''.join(lines)


def settings(scratch, mark):
    return dict(HOME=str(scratch / 'home'), PATH=f'{scratch / "stand-ins"}:/usr/bin:/bin:/usr/sbin:/sbin', TMPDIR=str(scratch / 'tmp'), LANG='en_US.UTF-8',
                TZ='America/Chicago', USER=mark, LOGNAME=mark, PYTHONDONTWRITEBYTECODE='1', INDEX_INTERVAL_MS='21600000')


def inside(home, path, what):
    if '\0' in str(path) or '..' in path.parts or home.resolve() not in path.resolve().parents:
        raise BadScenario(f'{what} leaves the throwaway home')
    return path


def moment(entry, now):
    day = now.date() + datetime.timedelta(days=entry.get('in_days', 0) - entry.get('days_ago', 0))
    hour, minute = (int(part) for part in entry.get('at', '00:00').split(':'))
    return datetime.datetime(day.year, day.month, day.day, hour, minute, tzinfo=ZONE)


def database(path, tables):
    path.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(str(path))
    connection.executescript(tables)
    return connection


def row_id(connection, table, **values):
    names = list(values)
    matched = ' AND '.join(f'{name} IS ?' for name in names)
    found = connection.execute(f'SELECT ROWID FROM {table} WHERE {matched}', list(values.values())).fetchone()
    return found[0] if found else insert(connection, table, **values)


def insert(connection, table, **values):
    return connection.execute(f'INSERT INTO {table} ({", ".join(values)}) VALUES ({", ".join("?" * len(values))})', list(values.values())).lastrowid


def write_mail(home, entries, now):
    base = home / 'Library/Mail/V10'
    index = database(base / 'MailData/Envelope Index', MAIL_TABLES)
    for entry in entries:
        sent, box, number = moment(entry, now), entry.get('mailbox', 'INBOX'), entry['id']
        name, address = email.utils.parseaddr(entry['from'])
        message = email.message.EmailMessage(policy=email.policy.SMTP.clone(linesep='\n'))
        message['From'], message['To'], message['Subject'] = entry['from'], entry['to'], entry['subject']
        message['Date'] = sent
        header = f'<{entry.get("message_id", str(number) + "@mail.example.com")}>'
        message['Message-ID'] = header
        message.set_content(entry['text'])
        if entry.get('html'):
            message.add_alternative(entry['html'], subtype='html')
            message.set_boundary(f'sample-part-{number}')
        raw = message.as_bytes()
        shards = '/'.join(reversed(str(number // 1000))) if number >= 1000 else ''
        path = inside(home, base / MAIL_ACCOUNT / f'{box}.mbox' / MAIL_STORE / 'Data' / shards / 'Messages' / f'{number}.emlx', f'mailbox {box}')
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(f'{len(raw)}\n'.encode() + raw + b'<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>flags</key><integer>1</integer></dict></plist>\n')
        insert(index, 'messages', ROWID=number, global_message_id=row_id(index, 'message_global_data', message_id_header=header),
               sender=row_id(index, 'addresses', address=address, comment=name), subject_prefix='', subject=row_id(index, 'subjects', subject=entry['subject']),
               date_received=int(sent.timestamp()), mailbox=row_id(index, 'mailboxes', url=f'imap://{MAIL_ACCOUNT}/{box.replace(" ", "%20")}'))
        for position, (label, recipient) in enumerate(email.utils.getaddresses([entry['to']])):
            insert(index, 'recipients', message=number, address=row_id(index, 'addresses', address=recipient, comment=label), type=1, position=position)
    index.commit()
    index.close()


def attributed(text):
    data = text.encode()
    if len(data) > 127:
        raise BadScenario('a message with "attributed" holds at most 127 bytes of text')
    return b'\x04\x0bstreamtyped\x81\xe8\x03\x84\x01@\x84\x84\x84\x12NSAttributedString\x00\x84\x84\x08NSObject\x00\x85\x92\x84\x84\x84\x08NSString\x01\x94\x84\x01+' + bytes([len(data)]) + data + b'\x86\x84\x02iI\x01'


def write_messages(home, entries, now):
    store = database(home / 'Library/Messages/chat.db', MESSAGE_TABLES)
    for number, entry in enumerate(entries, 1):
        people = entry['with'] if isinstance(entry['with'], list) else [entry['with']]
        group = entry.get('group')
        chat = row_id(store, 'chat', guid=f'iMessage;+;chat-{group}' if group else f'iMessage;-;{people[0]}', chat_identifier=f'chat-{group}' if group else people[0], display_name=group or '')
        handles = {person: row_id(store, 'handle', id=person) for person in people}
        for handle in handles.values():
            store.execute('INSERT OR IGNORE INTO chat_handle_join VALUES (?, ?)', (chat, handle))
        mine = bool(entry.get('from_me'))
        insert(store, 'message', ROWID=number, guid=f'sample-message-{number}', date=int(moment(entry, now).timestamp() - MAC_EPOCH) * 10 ** 9, is_from_me=int(mine),
               handle_id=0 if mine else handles[entry.get('from', people[0])], text=None if entry.get('attributed') else entry['text'],
               attributedBody=attributed(entry['text']) if entry.get('attributed') else None)
        store.execute('INSERT INTO chat_message_join VALUES (?, ?)', (chat, number))
    store.commit()
    store.close()


def write_events(home, entries, now):
    store = database(home / 'Library/Group Containers/group.com.apple.calendar/Calendar.sqlitedb', CALENDAR_TABLES)
    for number, entry in enumerate(entries, 1):
        whole, repeats = bool(entry.get('all_day')), entry.get('weeks', 1)
        calendar = row_id(store, 'Calendar', title=entry.get('calendar', 'Home'))
        place = row_id(store, 'Location', title=entry['location']) if entry.get('location') else None

        def span(week, entry=entry, whole=whole):
            start = moment(dict(entry, in_days=entry.get('in_days', 0) + 7 * week), now)
            end = start + datetime.timedelta(minutes=entry.get('minutes', 60)) if not whole else start.replace(hour=23, minute=59, second=59)
            return start.timestamp() - MAC_EPOCH, end.timestamp() - MAC_EPOCH, start.replace(hour=0, minute=0).timestamp() - MAC_EPOCH
        start, end, _ = span(0)
        insert(store, 'CalendarItem', ROWID=number, summary=entry['title'], description=entry.get('notes', ''), location_id=place, start_date=start, start_tz='_float' if whole else 'America/Chicago',
               end_date=end, all_day=int(whole), calendar_id=calendar, has_recurrences=int(repeats > 1), unique_identifier=f'sample-event-{number}')
        if repeats > 1:
            insert(store, 'Recurrence', owner_id=number)
        for week in range(repeats):
            begins, ends, day = span(week)
            insert(store, 'OccurrenceCache', day=day, event_id=number, calendar_id=calendar, occurrence_date=begins, occurrence_start_date=begins, occurrence_end_date=ends)
        for person in entry.get('people', []):
            insert(store, 'Participant', owner_id=number, identity_id=row_id(store, 'Identity', display_name=person), status=1, entity_type=0)
    store.commit()
    store.close()


def write_contacts(home, entries, now):
    store = database(home / 'Library/Application Support/AddressBook/Sources/SAMPLE/AddressBook-v22.abcddb', CONTACT_TABLES)
    for number, entry in enumerate(entries, 1):
        insert(store, 'ZABCDRECORD', Z_PK=number, ZUNIQUEID=f'SAMPLE-{number}:ABPerson', ZFIRSTNAME=entry.get('first'), ZLASTNAME=entry.get('last'), ZNICKNAME=entry.get('nickname'),
               ZORGANIZATION=entry.get('organization'), ZJOBTITLE=entry.get('job'))
        for address in entry.get('emails', []):
            insert(store, 'ZABCDEMAILADDRESS', ZOWNER=number, ZADDRESS=address, ZLABEL='home')
        for phone in entry.get('phones', []):
            insert(store, 'ZABCDPHONENUMBER', ZOWNER=number, ZFULLNUMBER=phone, ZLABEL='mobile')
    store.commit()
    store.close()


WRITERS = {'mail': write_mail, 'messages': write_messages, 'events': write_events, 'contacts': write_contacts}


class Client:
    def __init__(self, process):
        self.process, self.lines, self.log, self.number = process, queue.Queue(), [], 0
        self.readers = [threading.Thread(target=self.read_answers, daemon=True), threading.Thread(target=self.read_log, daemon=True)]
        for reader in self.readers:
            reader.start()

    def read_answers(self):
        for line in self.process.stdout:
            self.lines.put(line)
        self.lines.put(None)

    def read_log(self):
        for line in self.process.stderr:
            self.log.append(line.rstrip('\n'))

    def send(self, message):
        try:
            self.process.stdin.write(json.dumps(dict(jsonrpc='2.0', **message)) + '\n')
            self.process.stdin.flush()
        except (BrokenPipeError, ValueError):
            pass

    def ask(self, method, params, seconds):
        self.number += 1
        self.send(dict(id=self.number, method=method, params=params))
        ends = time.monotonic() + seconds
        while True:
            try:
                line = self.lines.get(timeout=max(0.01, ends - time.monotonic()))
            except queue.Empty:
                return 'timeout', {}
            if line is None:
                self.lines.put(None)
                return 'server ended', {}
            try:
                answer = json.loads(line)
            except ValueError:
                return 'not protocol', {'message': f'the server wrote a line to stdout that is not JSON: {line.strip()[:200]}'}
            if isinstance(answer, dict) and answer.get('id') == self.number:
                return (PROTOCOL_ERROR, answer['error']) if 'error' in answer else (ANSWERED, answer.get('result', {}))

    def call(self, words, seconds=STEP_SECONDS):
        if words[0] == LIST_TOOLS:
            code, result = self.ask(LIST_TOOLS, {}, seconds)
            tools = result.get('tools', []) if code == ANSWERED else []
            return code, '\n'.join([f'{len(tools)} tools', *(json.dumps(tool, ensure_ascii=False) for tool in tools)]) if code == ANSWERED else '', result.get('message', '')
        code, result = self.ask('tools/call', dict(name=words[0], arguments=tool_arguments(words[1:], words[0])), seconds)
        if code != ANSWERED:
            return code, '', result.get('message', '')
        text = '\n'.join(part.get('text', json.dumps(part)) for part in result.get('content', []))
        if result.get('structuredContent'):
            text += '\nstructuredContent: ' + json.dumps(result['structuredContent'], sort_keys=True)
        return TOOL_ERROR if result.get('isError') else ANSWERED, text, ''

    def leave(self):
        try:
            self.process.stdin.close()
        except (BrokenPipeError, ValueError):
            pass
        try:
            self.process.wait(timeout=GOODBYE_SECONDS)
            said = f'exit {self.process.returncode}'
        except subprocess.TimeoutExpired:
            said = f'still running {GOODBYE_SECONDS} seconds after the client left, so it was stopped'
        end_group(self.process.pid)
        self.process.wait()
        for reader in self.readers:
            reader.join(5)
        return said


class Bench:
    def __init__(self, tree, modules, node, scratch, scenario, mark, now):
        self.tree, self.node, self.scratch, self.scenario, self.mark, self.now = tree, node, scratch, scenario, mark, now
        self.home, self.real = scratch / 'home', real_home()
        self.environment = settings(scratch, mark)
        self.policy = policy(scratch, [tree, modules, node], [tree / 'tests', tree / '.git'], self.real)
        self.saved = dict(real_home=self.real, checkout=tree, home=self.home, node=node)
        self.client = None
        self.listener = socket.socket(socket.AF_UNIX)
        self.socket_folder = tempfile.TemporaryDirectory(prefix='try-', dir='/tmp')

    def build(self):
        for name in ('home/.apple-tools-mcp', 'tmp', 'log', 'stand-ins'):
            (self.scratch / name).mkdir(parents=True)
        self.saved['listening_socket'] = Path(self.socket_folder.name) / 's'
        self.listener.bind(str(self.saved['listening_socket']))
        self.listener.listen()
        for name in REFUSING:
            shutil.copy(STAND_INS / 'refuse', self.scratch / 'stand-ins' / name)
        seed = dict(json.loads((PARTS / 'sample.json').read_text()), **self.scenario.get('seed', {}))
        for kind, write in WRITERS.items():
            try:
                write(self.home, seed.get(kind, []), self.now)
            except (KeyError, TypeError, ValueError, AttributeError, OverflowError, sqlite3.Error) as error:
                raise BadScenario(f'the {kind} seed could not be written: {type(error).__name__} {error}') from error
        for name, content in seed.get('files', {}).items():
            path = inside(self.home, self.home / name, f'seed file {name}')
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(content if isinstance(content, str) else json.dumps(content))
        for name, value in self.scenario.get('env', {}).items():
            if not SETTING.fullmatch(name):
                raise BadScenario(f'env {name} cannot be set by a scenario')
            self.environment[name] = str(value)

    def start(self, command, seconds, **pipes):
        return subprocess.Popen(['/bin/sh', '-c', f'ulimit -t {seconds}; ulimit -f 524288; exec {SANDBOX} -D "OWN=$$" -p "$0" "$@"', self.policy, *command], cwd=self.home, env=self.environment,
                                start_new_session=True, **pipes)

    def fenced(self, command, stdin='', seconds=STEP_SECONDS):
        with tempfile.TemporaryFile() as given, tempfile.TemporaryFile() as output, tempfile.TemporaryFile() as errors:
            given.write(stdin.encode())
            given.seek(0)
            started = self.start(command, seconds, stdin=given, stdout=output, stderr=errors)
            try:
                code = started.wait(timeout=seconds)
            except subprocess.TimeoutExpired:
                code = 'timeout'
            finally:
                end_group(started.pid)
                remove_calendar_copies(started.pid)
            started.wait()
            return (code, *(os.pread(file.fileno(), os.fstat(file.fileno()).st_size, 0).decode(errors='replace') for file in (output, errors)))

    def check_fence(self, live):
        code, output, errors = self.fenced(['/usr/bin/python3', '-I', '-c', OPEN_LIVE_FILES], json.dumps([str(path) for path in [self.real, *live]]))
        if code:
            raise Refusal(f'the fence could not be set: {(errors or output).strip()[:200]}')
        answers = json.loads(output)
        reachable = [f'{" and ".join(answer)} {path}' for path, answer in answers.items() if answer]
        if reachable:
            raise Refusal(f'the fence does not hold: a command could {", ".join(reachable)}')
        return {Path(path) for path in answers}

    def check_paths(self):
        code, output, errors = self.fenced([str(self.node), '--input-type=module', '-e', RESOLVED_PATHS, str(self.tree), str(self.real)])
        try:
            found = json.loads(output.strip().splitlines()[-1]) if code == 0 else None
        except (IndexError, ValueError):
            found = None
        if not isinstance(found, dict):
            said = [line for line in errors.splitlines() if re.match(r'(?:file://|[A-Za-z]*Error\b)', line)] or [(errors or output).strip()[-300:]]
            return f'the server cannot start, because its modules do not load: {" ".join(said)[:400] or "they ended without an answer"}'
        if found:
            raise Refusal('state paths fall inside the real home: ' + '; '.join(f'{name} is {path}' for name, path in sorted(found.items())[:5]))
        return None

    def connect(self):
        self.client = Client(self.start([str(self.node), str(self.tree / 'index.js')], SERVER_SECONDS, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                        text=True, encoding='utf-8', errors='replace'))
        code, answer = self.client.ask('initialize', dict(protocolVersion='2025-06-18', capabilities={}, clientInfo=dict(name='try-apple-tools', version='1')), STEP_SECONDS)
        if code != ANSWERED:
            return f'the server did not start: {code} {answer.get("message", "")} {" ".join(self.client.log[-5:])[:400]}'
        self.client.send(dict(method='notifications/initialized'))
        ends = time.monotonic() + READY_SECONDS
        while time.monotonic() < ends:
            code, text, errors = self.client.call(['mail_recent', 'limit:=1'])
            if code != ANSWERED:
                return f'the server did not answer while it built its index: {code} {text or errors}'[:400]
            if not STILL_INDEXING.search(text):
                return None
            time.sleep(0.25)
        return f'the index was not ready after {READY_SECONDS} seconds'

    def leave(self):
        self.listener.close()
        self.socket_folder.cleanup()
        if not self.client:
            return 'not started'
        said = self.client.leave()
        remove_calendar_copies(self.client.process.pid)
        return said

    def fill(self, text):
        for name, value in self.saved.items():
            text = text.replace('{' + name + '}', str(value))
        return text

    def step(self, step):
        words = [self.fill(word) for word in step['run']]
        before, unsaved = contents(self.home), []
        missing = sorted({name for word in words for name in re.findall(r'\{([a-z_]+)\}', word) if any(name in other.get('save', {}) for other in self.scenario['steps'])})
        if missing:
            code, output, errors = NOT_CALLED, '', f'try-apple-tools: no earlier step saved {", ".join(missing)}'
        elif words[0] == 'sh':
            code, output, errors = self.fenced(['/bin/sh', *words[1:]], self.fill(step.get('stdin', '')))
        else:
            try:
                code, output, errors = self.client.call(words)
            except BadScenario as error:
                code, output, errors = NOT_CALLED, '', f'try-apple-tools: {error}'
        after = contents(self.home)
        for name, pattern in step.get('save', {}).items():
            match = re.search(pattern, output)
            if match and match.groups():
                self.saved[name] = match.group(1)
            else:
                unsaved.append(f'the output does not match {pattern} to save as {name}')
        changed = sorted(name for name in before.keys() | after.keys() if before.get(name) != after.get(name))
        return dict(words=words, code=code, output=output, errors=errors, before=before, after=after, changed=changed,
                    problems=problems(step['expect'], code, output + errors, changed) + unsaved)


def end_group(group):
    try:
        os.killpg(group, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        pass


def remove_calendar_copies(process):
    folder, name = os.path.split(CALENDAR_COPY)
    for left in Path(folder).glob(f'{name}{process}-*'):
        left.unlink()


def contents(folder):
    found, index, top = {}, [], os.open(folder, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        for where, _, names, inside in os.fwalk('.', dir_fd=top, follow_symlinks=False):
            for name in sorted(names):
                path = os.path.normpath(os.path.join(where, name))
                try:
                    there = os.stat(name, dir_fd=inside, follow_symlinks=False)
                    if not stat.S_ISREG(there.st_mode) or any(fnmatch.fnmatch(path, quiet) for quiet in QUIET_FILES):
                        continue
                    if path.startswith(INDEX_FOLDER + '/'):
                        index.append(f'{path} {there.st_size}')
                        continue
                    with os.fdopen(os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=inside), 'rb') as file:
                        found[path] = file.read()
                except FileNotFoundError:
                    continue
                except PermissionError:
                    found[path] = b'(this file cannot be read)'
    finally:
        os.close(top)
    return dict(found, **({INDEX_FOLDER: '\n'.join(sorted(index)).encode()} if index else {}))


def problems(expected, code, said, changed):
    allowed = expected['exit'] if isinstance(expected['exit'], list) else [expected['exit']]
    found = [] if code in allowed else [f'exit {code}, expected {" or ".join(map(str, allowed))}']
    found += [f'the output does not say "{text}"' for text in expected.get('says', []) if text not in said]
    found += [f'the output says "{text}"' for text in expected.get('never_says', []) if text in said]
    found += [f'{pattern} did not change' for pattern in expected.get('changes', []) if not fnmatch.filter(changed, pattern)]
    found += [f'{name} changed' for pattern in expected.get('unchanged', []) for name in fnmatch.filter(changed, pattern)]
    return found


def file_change(name, before, after, full):
    sign = '+' if before is None else '-' if after is None else '~'
    if name == INDEX_FOLDER:
        return [f'  {sign} {name}']
    try:
        old, new = ((value or b'').decode().splitlines() for value in (before, after))
    except UnicodeDecodeError:
        return [f'  {sign} {name} ({len(after or b"")} bytes)']
    lines = [line for line in difflib.unified_diff(old, new, lineterm='', n=0) if line[:1] in '+-' and line[:3] not in ('+++', '---')]
    if full:
        return [f'  {sign} {name}', *('      ' + part for line in lines for part in re.sub(r',(?= ?")', ',\n', line).splitlines())]
    shown = [f'      {line[:300]}{"..." if len(line) > 300 else ""}' for line in lines[:10]]
    return [f'  {sign} {name}', *shown, *([f'      ... {len(lines) - 10} more lines'] if len(lines) > 10 else [])]


def step_text(number, result, full=False):
    lines = [f'$ {" ".join(json.dumps(word, ensure_ascii=False) if re.search(r"[^A-Za-z0-9_./:=@%+,-]", word) else word for word in result["words"])}']
    lines += ['  ' + line for line in result['output'].splitlines()]
    lines += ['  err: ' + line for line in result['errors'].splitlines()]
    lines += [f'  exit {result["code"]}', '  changed on disk:' if result['changed'] else '  changed on disk: nothing']
    for name in result['changed']:
        lines += ['  ' + line for line in file_change(name, result['before'].get(name), result['after'].get(name), full)]
    lines += [f'  step {number}: ' + ('as expected' if not result['problems'] else 'NOT AS EXPECTED: ' + '; '.join(result['problems']))]
    return '\n'.join(lines)


def distance(value, start):
    try:
        seconds = int(value) / 1000 if value.isdigit() else datetime.datetime.fromisoformat(value.replace('Z', '+00:00')).timestamp()
    except ValueError:
        return value
    minutes = int((seconds - start + 120) // 300) * 5
    return value if minutes < -1440 else f'<time {minutes:+d} min>' if minutes else '<time now>'


def steady(text, scratch, tree, start):
    for path, name in ((scratch, '<scratch>'), (tree, '<checkout>')):
        text = text.replace(str(path), name)
    for pattern, name in ((r'\b\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.(?!000)\d{3}Z', lambda found: distance(found[0], start)),
                          (r'\b1[789]\d{11}\b', lambda found: distance(found[0], start)), (r'(\bpid"?:? )\d+', r'\1<pid>'),
                          (r'("(?:previous|integrity)_hash": ?")[0-9a-f]+', r'\1<hash>'),
                          (r'\btry-[0-9a-f]{12}\b', '<run>'), (r'\bxcrun_db-\w+', 'xcrun_db-<name>')):
        text = re.sub(pattern, name, text)
    return text


def live_files():
    home = real_home()
    return [home / name for name in (*OWN_STATE, *LIVE_STORES)]


def fingerprint(path):
    try:
        there = path.lstat()
        return there.st_ino, there.st_size, there.st_mtime_ns
    except OSError as error:
        return type(error).__name__


def holds_mark(path, mark):
    if not any(path == real_home() / name for name in OWN_STATE):
        return False
    try:
        with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as file:
            return mark.encode() in file.read()
    except OSError:
        return False


def live_changes(before, denied, mark):
    ours, others = [], []
    for path, earlier in before.items():
        if fingerprint(path) != earlier:
            (ours if path not in denied or holds_mark(path, mark) else others).append(str(path))
    return ours, others


def counted(calls):
    return [call + (f' ({count} times)' if count > 1 else '') for call, count in sorted(Counter(calls).items())]


def run_scenario(name, scenario, side, folder, mark, live, now):
    scratch = folder / uuid.uuid4().hex[:8]
    scratch.mkdir()
    bench = Bench(side['tree'], side['modules'], side['node'], scratch, scenario, mark, now)
    bench.build()
    denied = bench.check_fence(live)
    trouble, texts, whole, began = bench.check_paths(), [], [], time.time()
    failure = trouble and f'{name}: {trouble}'
    try:
        if not trouble and any(step['run'][0] != 'sh' for step in scenario['steps']):
            trouble = bench.connect()
            failure = trouble and f'{name}: {trouble}'
        for number, step in enumerate([] if failure else scenario['steps'], 1):
            start = time.time()
            result = bench.step(step)
            texts.append(step_text(number, result))
            whole.append(steady(step_text(number, result, full=True), scratch, side['tree'], start))
            if result['problems'] and failure is None:
                failure = f'{name} step {number} ({" ".join(result["words"][:2])}): {"; ".join(result["problems"])}'
    finally:
        ended = bench.leave()
    refused = contents(scratch / 'log').get('refused', b'').decode(errors='replace').splitlines()
    return dict(name=name, failure=failure, denied=denied, texts=texts, refused=counted(refused), ended=ended,
                log=bench.client.log if bench.client else [], steady=whole,
                steady_refused=counted(steady(call, scratch, side['tree'], began) for call in refused))


def without_filters(tree):
    listed = subprocess.run(['git', '-C', str(tree), 'config', '--null', '--name-only', '--get-regexp', r'^filter\..*\.(clean|smudge|process|required)$'], capture_output=True, timeout=120)
    keys = [key for key in listed.stdout.decode(errors='surrogateescape').split('\0') if key]
    first = int(os.environ.get('GIT_CONFIG_COUNT') or 0)
    environment = dict(os.environ, GIT_CONFIG_COUNT=str(first + len(keys)))
    for number, key in enumerate(keys, first):
        environment[f'GIT_CONFIG_KEY_{number}'] = key
        environment[f'GIT_CONFIG_VALUE_{number}'] = 'false' if key.endswith('.required') else ''
    return environment


def git(tree, *arguments):
    result = subprocess.run(['git', '--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-C', str(tree), *arguments], capture_output=True, timeout=120,
                            env=without_filters(tree))
    if result.returncode:
        raise Refusal(f'git {arguments[0]} failed in {tree}: {result.stderr.decode(errors="replace").strip()[:200]}')
    return result.stdout


def clean_copy(tree, reference, folder, modules):
    commit = git(tree, 'rev-parse', '--verify', '--end-of-options', reference + '^{commit}').decode().strip()
    base = folder / 'base'
    base.mkdir()
    with tarfile.open(fileobj=io.BytesIO(git(tree, 'archive', '--format=tar', commit))) as archive:
        root = str(base) + os.sep
        for member in archive.getmembers():
            if not os.path.normpath(root + member.name).startswith(root) and os.path.normpath(root + member.name) != str(base):
                raise Refusal(f'{reference} holds a path that leaves its folder: {member.name}')
        archive.extractall(base)
    if not (base / 'node_modules').exists():
        (base / 'node_modules').symlink_to(modules)
    return base, commit


def tree_name(tree):
    head = git(tree, 'rev-parse', 'HEAD').decode().strip()[:10]
    return head + (' with uncommitted changes' if git(tree, 'status', '--porcelain', '--ignore-submodules=all').strip() else '')


def differences(name, base, mine):
    lines = []
    for number in range(max(len(base['steady']), len(mine['steady']))):
        old, new = (run['steady'][number].splitlines() if number < len(run['steady']) else ['(this step was not reached)'] for run in (base, mine))
        found = list(difflib.unified_diff(old, new, 'main', 'checkout', lineterm='', n=0))
        if found:
            lines += [f'{name} step {number + 1}: {mine["texts"][number].splitlines()[0] if number < len(mine["texts"]) else base["texts"][number].splitlines()[0]}', *found[2:]]
    refused = [f'{sign} refused call: {call}' for sign, left, right in (('-', base, mine), ('+', mine, base)) for call in left['steady_refused'] if call not in right['steady_refused']]
    ended = [f'- {base["ended"]}', f'+ {mine["ended"]}'] if base['ended'] != mine['ended'] else []
    return lines + ([f'{name} refused calls:', *refused] if refused else []) + ([f'{name} when the client left, the server:', *ended] if ended else [])


def chosen(name):
    if name == 'all':
        return {path.stem: load_scenario(path) for path in sorted(SCENARIOS.glob('*.json'))}
    path = Path(name) if name.endswith('.json') else SCENARIOS / f'{name}.json'
    if not path.is_file():
        raise BadScenario(f'no scenario {name}; scripts/try-apple-tools --list names them')
    return {path.stem: load_scenario(path)}


def prepare(checkout, scratch):
    if sys.platform != 'darwin' or not os.access(SANDBOX, os.X_OK):
        raise Refusal('the fence needs macOS sandbox-exec, and this host has none')
    tree, real = Path(checkout).resolve(), real_home()
    if any(not (tree / name).is_file() for name in PRODUCT_FILES):
        raise Refusal(f'{tree} is not an Apple Tools MCP checkout')
    modules = (tree / 'node_modules').resolve()
    node = shutil.which('node', path=os.pathsep.join([os.environ.get('PATH', ''), str(real / '.local/node/bin'), '/opt/homebrew/bin', '/usr/local/bin']))
    if not node:
        raise Refusal('node is not on PATH')
    if any((real / name).is_relative_to(readable) for name in LIVE_STORES for readable in (tree, modules)):
        raise Refusal(f'{tree} holds live data, so its code cannot be opened without opening that too')
    if not modules.is_dir():
        raise Refusal(f'{tree} has no node_modules; run npm ci --ignore-scripts there first')
    if not (modules / MODEL).is_file():
        raise Refusal(f'the search model is not in {modules}, and the fence has no network to fetch it; run this once in {tree}: {MODEL_COMMAND}')
    parent = Path(scratch or tempfile.gettempdir()).resolve()
    if parent.is_relative_to(real):
        raise Refusal(f'the throwaway home would be inside the real home: {parent}')
    return dict(tree=tree, modules=modules, node=Path(node).resolve()), Path(tempfile.mkdtemp(prefix='try-apple-tools-', dir=parent))


def show(run):
    print(f'== {run["name"]} ==')
    print('\n'.join(run['texts']))
    print('refused calls: ' + ('; '.join(call[:160] for call in run['refused']) if run['refused'] else 'none'))
    print(f'when the client left, the server: {run["ended"]}')
    if run['failure']:
        print(f'FAILED: {run["failure"]}')
        if run['log']:
            print('server log, last lines:\n' + '\n'.join('  ' + line[:300] for line in run['log'][-15:]))
    print()


def outcome(command, result):
    print(' '.join(f'Decisive outcome: ran: {command} -> result: {result}'.split()))


def removal_problem(folder):
    shutil.rmtree(folder, ignore_errors=True)
    return f'the throwaway folder could not be removed, delete it by hand: {folder}' if os.path.lexists(folder) else None


def try_checkout(args, scenarios, command):
    side, folder = prepare(args.checkout, args.scratch)
    mark, now = 'try-' + uuid.uuid4().hex[:12], datetime.datetime.now(ZONE)
    before = {path: fingerprint(path) for path in live_files()}
    denied, runs = set(before), []
    try:
        version = tree_name(side['tree'])
        print(f'Checkout {side["tree"]} at {version}')
        base, commit = clean_copy(side['tree'], args.base, folder, side['modules']) if args.compare else (None, None)
        if base:
            print(f'Compared with {args.base} at {commit[:10]}')
            if (base / 'package-lock.json').read_bytes() != (side['tree'] / 'package-lock.json').read_bytes():
                print(f'The two package-lock.json files differ, and both sides ran on the packages in {side["modules"]}, so a difference that comes from a package does not show')
        print(flush=True)
        for name, scenario in scenarios.items():
            old = run_scenario(name, scenario, dict(side, tree=base), folder, mark, list(before), now) if base else None
            run = run_scenario(name, scenario, side, folder, mark, list(before), now)
            denied &= run['denied']
            runs.append(run)
            if old is None:
                show(run)
            else:
                run['differences'] = differences(name, old, run)
                print('\n'.join(run['differences'] or [f'{name}: no difference from {args.base}']))
                print('\n'.join(f'FAILED on {where}: {side_run["failure"]}' for where, side_run in (('the checkout', run), (args.base, old)) if side_run['failure']) + '\n', flush=True)
    finally:
        left = None if args.keep else removal_problem(folder)
        if args.keep:
            print(f'Kept: {folder}')
        if left:
            print(left)
        ours, others = live_changes(before, denied, mark)
        for path in others:
            print(f'Live file changed by something else during the run (the fence denied it to this run): {path}')
        for path in ours:
            print(f'LIVE STATE CHANGED, and this run could have done it: {path}')
    failures = [run['failure'] for run in runs if run['failure']]
    result = f'{len(runs) - len(failures)} of {len(runs)} scenarios passed on {version}'
    if args.compare:
        differing = [run['name'] for run in runs if run['differences']]
        result += f', {"different from " + args.base + " in " + ", ".join(differing) if differing else "no difference from " + args.base} ({commit[:10]})'
    result += '; FAILED: ' + ' | '.join(failures) if failures else ''
    result += f'; {left}' if left else ''
    outcome(command, result + ('; LIVE STATE CHANGED: ' + ', '.join(ours) if ours else '; live state untouched by this run'))
    return LIVE_CHANGED if ours else FAILED if failures else PASSED


def main(arguments):
    parser = argparse.ArgumentParser(prog='try-apple-tools', description='Run a checkout\'s real MCP server on a throwaway home with made up people, fenced off from live mail, messages, calendars and contacts (docs/shared-test-tool.md).',
                                     epilog='Exit codes: 0 as expected, 1 a step was not as expected, 2 bad arguments or scenario, 3 refused to start, 4 live state changed.')
    parser.add_argument('checkout', nargs='?', help='the checkout to run, such as a PR worktree')
    parser.add_argument('--scenario', help='a built in name, all, or a path to a scenario file')
    parser.add_argument('--compare', action='store_true', help='run the same scenario on a clean copy of main and print only the differences')
    parser.add_argument('--base', default='origin/main', help='what --compare compares with (default origin/main, as last fetched)')
    parser.add_argument('--scratch', help='folder for the throwaway home (default: the system temporary folder)')
    parser.add_argument('--keep', action='store_true', help='leave the throwaway home in place')
    parser.add_argument('--list', action='store_true', help='name the built in scenarios')
    args = parser.parse_args(arguments)
    for name in (signal.SIGTERM, signal.SIGHUP):
        signal.signal(name, lambda number, frame: sys.exit(128 + number))
    try:
        if args.list:
            for name, scenario in chosen('all').items():
                print(f'{name}: {scenario["about"]}')
            return PASSED
        if not args.checkout or not args.scenario:
            parser.error('give a checkout and --scenario, or --list')
        return try_checkout(args, chosen(args.scenario), shlex.join(['scripts/try-apple-tools', *arguments]))
    except KeyboardInterrupt:
        print('try-apple-tools: stopped by Ctrl-C', file=sys.stderr)
        return INTERRUPTED
    except BadScenario as error:
        print(f'try-apple-tools: {error}', file=sys.stderr)
        return BAD_USAGE
    except (Refusal, OSError, subprocess.SubprocessError) as error:
        print(f'try-apple-tools REFUSED to run: {error}', file=sys.stderr)
        print(' '.join(f'Decisive outcome: inconclusive: try-apple-tools refused to run, {error}'.split()))
        return REFUSED


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
