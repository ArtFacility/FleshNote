import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { editorHtmlToFolioBody } from './folioBody.js'

describe('editorHtmlToFolioBody', () => {
  it('returns empty blocks for empty or invalid inputs', () => {
    assert.deepEqual(editorHtmlToFolioBody(''), { v: 1, blocks: [] })
    assert.deepEqual(editorHtmlToFolioBody('   \n\t  '), { v: 1, blocks: [] })
    assert.deepEqual(editorHtmlToFolioBody(null), { v: 1, blocks: [] })
    assert.deepEqual(editorHtmlToFolioBody('<p><br></p><p>   </p>'), { v: 1, blocks: [] })
  })

  it('converts paragraphs with bold, italic, underline, strike and canonical mark ordering', () => {
    const html =
      '<p>Hello <strong>bold</strong>, <em>italic</em>, <u>under</u>, <s>gone</s>, and <del><u><em><b>all</b></em></u></del>.</p>'
    assert.deepEqual(editorHtmlToFolioBody(html), {
      v: 1,
      blocks: [
        {
          t: 'p',
          runs: [
            { text: 'Hello ' },
            { text: 'bold', m: ['b'] },
            { text: ', ' },
            { text: 'italic', m: ['i'] },
            { text: ', ' },
            { text: 'under', m: ['u'] },
            { text: ', ' },
            { text: 'gone', m: ['s'] },
            { text: ', and ' },
            { text: 'all', m: ['b', 'i', 'u', 's'] },
            { text: '.' },
          ],
        },
      ],
    })
  })

  it('coalesces adjacent runs with identical marks', () => {
    const html = '<p><strong>Hello </strong><b>world</b> and <em>one</em><em> two</em></p>'
    assert.deepEqual(editorHtmlToFolioBody(html), {
      v: 1,
      blocks: [
        {
          t: 'p',
          runs: [
            { text: 'Hello world', m: ['b'] },
            { text: ' and ' },
            { text: 'one two', m: ['i'] },
          ],
        },
      ],
    })
  })

  it('unwraps FleshNote entity/twist/knowledge/relationship/milestone/time spans and {{...}} markers', () => {
    const html = [
      '<p>',
      '<span data-entity-type="character" data-entity-id="1" class="entity-link character"><em>Mara</em></span> ',
      '<span data-twist-id="4">held the key</span> ',
      '<span data-knowledge-id="2">silently</span> ',
      '<span data-relationship-id="7">near</span> ',
      '<span data-milestone-id="9">the gate</span> ',
      '<span data-time-id="3">at dusk</span>.',
      '</p>',
      '<p>{{char:1|Mara}} met {{twist:1|the traitor}} with {{knowledge:1:2|the code}} at {{time:1:0|midnight}}.</p>',
    ].join('')

    assert.deepEqual(editorHtmlToFolioBody(html), {
      v: 1,
      blocks: [
        {
          t: 'p',
          runs: [
            { text: 'Mara', m: ['i'] },
            { text: ' held the key silently near the gate at dusk.' },
          ],
        },
        {
          t: 'p',
          runs: [{ text: 'Mara met the traitor with the code at midnight.' }],
        },
      ],
    })
  })

  it('strips #TODO to end of block/<br>/newline and removes epistemic {secret/knows/believes:...}', () => {
    const html = [
      '<p>First line. #TODO expand this scene</p>',
      '<p>Before #TODO inline note<br>After break</p>',
      '<p><em>#TODO entire block is a todo</em></p>',
      '<p>Public prose{secret:hidden truth}{knows:mara:fact}{believes:john:lie} continues.</p>',
    ].join('')

    assert.deepEqual(editorHtmlToFolioBody(html), {
      v: 1,
      blocks: [
        { t: 'p', runs: [{ text: 'First line.' }] },
        { t: 'p', runs: [{ text: 'Before After break' }] },
        { t: 'p', runs: [{ text: 'Public prose continues.' }] },
      ],
    })
  })

  it('converts headings, blockquotes, lists, and center alignment', () => {
    const html = [
      '<h2 style="text-align: center">Chapter One</h2>',
      '<blockquote><p>First quoted line.</p><p align="center">Centered quote.</p></blockquote>',
      '<blockquote>Direct inline <em>quote</em></blockquote>',
      '<ul><li>First item</li><li>Second <b>item</b></li></ul>',
      '<p style="text-align: center">Centered prose</p>',
    ].join('')

    assert.deepEqual(editorHtmlToFolioBody(html), {
      v: 1,
      blocks: [
        { t: 'h', align: 'center', runs: [{ text: 'Chapter One' }] },
        { t: 'quote', runs: [{ text: 'First quoted line.' }] },
        { t: 'quote', align: 'center', runs: [{ text: 'Centered quote.' }] },
        { t: 'quote', runs: [{ text: 'Direct inline ' }, { text: 'quote', m: ['i'] }] },
        { t: 'p', runs: [{ text: 'First item' }] },
        { t: 'p', runs: [{ text: 'Second ' }, { text: 'item', m: ['b'] }] },
        { t: 'p', align: 'center', runs: [{ text: 'Centered prose' }] },
      ],
    })
  })

  it('handles <hr> and standalone scene-break paragraphs, trimming leading/trailing/consecutive breaks', () => {
    const html = [
      '<hr>',
      '<p>***</p>',
      '<p>Opening paragraph.</p>',
      '<hr>',
      '<p>* * *</p>',
      '<p>---</p>',
      '<p>Middle paragraph.</p>',
      '<p>— — —</p>',
      '<p>###</p>',
      '<p>···</p>',
      '<p>Closing paragraph.</p>',
      '<hr>',
    ].join('')

    assert.deepEqual(editorHtmlToFolioBody(html), {
      v: 1,
      blocks: [
        { t: 'p', runs: [{ text: 'Opening paragraph.' }] },
        { t: 'break' },
        { t: 'p', runs: [{ text: 'Middle paragraph.' }] },
        { t: 'break' },
        { t: 'p', runs: [{ text: 'Closing paragraph.' }] },
      ],
    })
  })

  it('splits paragraphs on double <br> and decodes HTML entities safely', () => {
    const html =
      '<p>Cats &amp; dogs &lt;3 &quot;treats&quot; &apos;here&apos; &#39;now&#39;&nbsp;please &#8212; &#x2026;<br><br>Next&nbsp;beat.</p>'
    assert.deepEqual(editorHtmlToFolioBody(html), {
      v: 1,
      blocks: [
        { t: 'p', runs: [{ text: 'Cats & dogs <3 "treats" \'here\' \'now\' please — …' }] },
        { t: 'p', runs: [{ text: 'Next beat.' }] },
      ],
    })
  })
})
