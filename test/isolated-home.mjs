import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

// Never register disposable test checkouts in a developer's project catalog.
const dir = mkdtempSync(join(tmpdir(),'factory-test-home-'))
process.env.FACTORY_HOME = dir
process.on('exit',()=>rmSync(dir,{recursive:true,force:true}))
