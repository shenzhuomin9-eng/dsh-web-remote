import { loadClientModule } from './client-module.mjs'
const loaded = loadClientModule('../client/index.js')
try {
  await loaded.exports.loadPanel()
  console.log('panel:', loaded.exports.__bundle.panel ? 'ok' : 'null')
} catch (error) {
  console.log('ERR:', error && error.message)
  console.log('candidates:', JSON.stringify(error && error.candidates || []))
}