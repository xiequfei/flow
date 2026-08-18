import assert from 'node:assert/strict'
import test from 'node:test'
import { allowed, render } from '../plugins/preview.js'

test('allowed is txt/md only', () => {
  assert.equal(allowed('/tmp/note.md'), true)
  assert.equal(allowed('/tmp/note.markdown'), true)
  assert.equal(allowed('/tmp/note.txt'), true)
  assert.equal(allowed('/tmp/note.js'), false)
  assert.equal(allowed('/tmp/note.html'), false)
})

test('render escapes html and paints markdown', () => {
  assert.match(render('<script>x</script>', '.txt'), /&lt;script&gt;/)
  assert.doesNotMatch(render('<script>x</script>', '.md'), /<script>/)
  assert.match(render('# Hello', '.md'), /<h1>Hello<\/h1>/)
  assert.match(render('**bold** and `code`', '.md'), /<strong>bold<\/strong>/)
  assert.match(render('**bold** and `code`', '.md'), /<code>code<\/code>/)
  assert.match(render('[x](https://example.com)', '.md'), /href="https:\/\/example.com"/)
  assert.doesNotMatch(render('[x](javascript:alert(1))', '.md'), /href="javascript/)
})
