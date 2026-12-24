import { describe, it, expect, vi, afterAll } from 'vitest'
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'atm-contacts-'))
const source = path.join(home, 'Library/Application Support/AddressBook/Sources/fixture')
fs.mkdirSync(source, { recursive: true })
execFileSync('sqlite3', [path.join(source, 'AddressBook-v22.abcddb'), `
  CREATE TABLE ZABCDRECORD (Z_PK INTEGER PRIMARY KEY, ZUNIQUEID TEXT, ZFIRSTNAME TEXT, ZLASTNAME TEXT,
    ZNICKNAME TEXT, ZORGANIZATION TEXT, ZDEPARTMENT TEXT, ZJOBTITLE TEXT);
  CREATE TABLE ZABCDEMAILADDRESS (ZOWNER INTEGER, ZADDRESS TEXT, ZLABEL TEXT);
  CREATE TABLE ZABCDPHONENUMBER (ZOWNER INTEGER, ZFULLNUMBER TEXT, ZLABEL TEXT);
  INSERT INTO ZABCDRECORD (Z_PK, ZFIRSTNAME, ZLASTNAME, ZNICKNAME, ZORGANIZATION) VALUES
    (1, 'Robert', 'Example', 'Bob', 'Acme'),
    (2, 'Robin', 'Sample', NULL, NULL),
    (3, NULL, NULL, NULL, 'Widget Works');
  INSERT INTO ZABCDEMAILADDRESS VALUES (1, 'Bob.Example@example.com', 'home');
  INSERT INTO ZABCDPHONENUMBER VALUES (1, '+1 (202) 555-0123', 'mobile');
`])
vi.stubEnv('HOME', home)
const contacts = await import('../../contacts.js')

afterAll(() => {
  vi.unstubAllEnvs()
  fs.rmSync(home, { recursive: true, force: true })
})

describe('contacts read from AddressBook', () => {
  it('resolves a person by email, phone, exact name and search', () => {
    const {
      resolveEmail, resolvePhone, resolveByExactName, lookupContact, searchContacts, formatContact
    } = contacts
    const ids = (list) => list.map((c) => c.id)

    expect(resolveEmail('bob.example@EXAMPLE.com').id).toBe(1)
    expect(resolvePhone('202-555-0123').id).toBe(1)
    expect(resolvePhone('+12025550123').id).toBe(1)

    expect(ids(resolveByExactName('bob'))).toEqual([1])
    expect(ids(resolveByExactName('Robert Example'))).toEqual([1])
    expect(resolveByExactName('rob')).toEqual([])

    expect(lookupContact('bob.example@example.com').id).toBe(1)
    expect(lookupContact('(202) 555-0123').id).toBe(1)
    expect(lookupContact('Robi').id).toBe(2)
    expect(lookupContact('robin.sample@nowhere.invalid')).toBeNull()
    expect(lookupContact('desk.12025550123@nowhere.invalid')).toBeNull()
    expect(lookupContact('Bobby <bob.example@example.com>').id).toBe(1)
    expect(lookupContact(' bob.example@example.com ').id).toBe(1)
    expect(lookupContact('Bobby <mailto:bob.example@example.com>').id).toBe(1)
    expect(lookupContact('')).toBeNull()

    expect(ids(searchContacts('acme'))).toEqual([1])
    expect(searchContacts('', 2)).toHaveLength(2)
    expect(searchContacts('zzz')).toEqual([])

    expect(formatContact(resolveEmail('bob.example@example.com'))).toBe('Robert Example (Acme)')
    expect(formatContact(searchContacts('widget')[0])).toBe('Widget Works')
    expect(formatContact(null)).toBe('Unknown')
  })
})
