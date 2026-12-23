import { describe, it, expect } from 'vitest'
import { isIndexerMode, isPermissionsMode, isHttpMode, isHttpTokenMode } from '../../lib/processMode.js'

const BIN = '/usr/local/bin/apple-tools-'
const PACKAGED = '/opt/homebrew/lib/node_modules/apple-tools-mcp/bin/apple-tools-'

describe('process mode', () => {
  it('picks one mode from the command line, with a subcommand winning over the bin name', () => {
    const rows = [
      [[], 'mcp'],
      [['node', `${BIN}mcp`], 'mcp'],
      [['node', 'index.js', '--mode=mcp'], 'mcp'],
      [['node', 'index.js', '--mode', 'stdio'], 'mcp'],
      [['node', 'index.js', '--mode=indexer'], 'indexer'],
      [['node', 'index.js', '--mode', 'indexer'], 'indexer'],
      [['node', `${BIN}indexer`], 'indexer'],
      [['node', `${PACKAGED}indexer.js`], 'indexer'],
      [['node', `${BIN}mcp`, 'permissions'], 'permissions'],
      [['node', 'index.js', '--mode=permissions'], 'permissions'],
      [['node', 'index.js', '--mode', 'permissions'], 'permissions'],
      [['node', `${BIN}indexer`, 'permissions'], 'permissions'],
      [['node', `${BIN}http`, 'permissions'], 'permissions'],
      [['node', 'index.js', '--transport=http'], 'http'],
      [['node', 'index.js', '--transport', 'http'], 'http'],
      [['node', 'index.js', '--mode=http'], 'http'],
      [['node', `${BIN}http`], 'http'],
      [['node', `${PACKAGED}http.js`], 'http'],
      [['node', `${BIN}mcp`, 'http-token'], 'http-token'],
      [['node', 'index.js', '--mode=http-token'], 'http-token'],
      [['node', `${BIN}http`, 'http-token'], 'http-token']
    ]
    const modes = { indexer: isIndexerMode, permissions: isPermissionsMode, http: isHttpMode, 'http-token': isHttpTokenMode }
    for (const [argv, want] of rows) {
      const got = Object.keys(modes).filter((mode) => modes[mode](argv))
      expect(got, argv.join(' ')).toEqual(want === 'mcp' ? [] : [want])
    }
  })
})
