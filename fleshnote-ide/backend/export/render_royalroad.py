"""Royal Road HTML fragment renderer for the export block model.

Emits clean TinyMCE-safe HTML (`<p>`, `<h2>`/`<h3>`, `<strong>`, `<em>`,
`<u>`, `<s>`, `<sub>`, `<sup>`, `<code>`, `<a>`, `<blockquote>`, `<ul>`/`<ol>`,
`<hr />`, and centered proof footer `style="text-align: center;"`) so exported
chapters paste directly as rich HTML into Royal Road's chapter editor.
"""
import html

from export.render_ao3 import _valid_proof_url, blocks_ao3, esc


def render(project_title, author_name, chapters, content_mode="prose", proof_url=None) -> str:
    """Render selected chapters as a Royal Road TinyMCE-safe HTML fragment."""
    full = content_mode == "full"
    multi = len(chapters) > 1
    out = []

    def note_ref(n):
        return "<sup>[%d]</sup>" % n

    for ch in chapters:
        if multi:
            if ch.label:
                out.append('<p style="text-align: center;"><em>%s</em></p>' % esc(ch.label))
            out.append('<h2 style="text-align: center;">%s</h2>' % esc(ch.title))
        body = blocks_ao3(ch.blocks, note_ref, full)
        if body:
            out.append(body)
        if ch.footnotes:
            out.append("<hr />")
            out.append("<p><strong>Author Notes</strong></p>")
            out.append("<ol>")
            for note in ch.footnotes:
                out.append("<li>%s</li>" % html.escape(str(note or ""), quote=False))
            out.append("</ol>")

    safe_proof = _valid_proof_url(proof_url)
    if safe_proof:
        out.append("<hr />")
        out.append(
            '<p style="text-align: center;"><em>Written in FleshNote \u00b7 <a href="%s" rel="nofollow">'
            "View Pentimento writing replay &amp; proof</a></em></p>" % esc(safe_proof)
        )

    joined = "\n".join(out).rstrip()
    return (joined + "\n") if joined else ""


_RR_PREVIEW_CSS = """
html {
  background: #131820;
  scrollbar-width: thin;
  scrollbar-color: rgba(255, 255, 255, 0.2) transparent;
}
::-webkit-scrollbar { width: 6px; height: 6px; }
::-webkit-scrollbar-track, ::-webkit-scrollbar-corner { background: transparent; }
::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, 0.2); border-radius: 3px; }
::-webkit-scrollbar-thumb:hover { background: rgba(255, 255, 255, 0.35); }
body {
  margin: 0 auto;
  padding: 2.2em 1.8em 3.5em;
  max-width: 44em;
  background: #131820;
  color: #e4e7ec;
  font-family: 'Open Sans', 'Segoe UI', Roboto, Arial, sans-serif;
  font-size: 15px;
  line-height: 1.65;
  overflow-wrap: break-word;
}
.rr-ch-head {
  text-align: center;
  margin: 0 0 1.8em;
  padding-bottom: 1em;
  border-bottom: 1px solid #263040;
}
.rr-ch-head h2 {
  font-weight: 600;
  font-size: 1.45em;
  margin: 0;
  color: #f3f5f8;
}
.rr-body h2, .rr-body h3 {
  font-weight: 600;
  color: #f3f5f8;
}
.rr-body h2 {
  font-size: 1.4em;
  margin: 1.8em 0 0.8em;
  text-align: center;
}
.rr-body h3 {
  font-size: 1.15em;
  margin: 1.4em 0 0.6em;
}
.rr-body p {
  margin: 1em 0;
}
.rr-body hr {
  width: 38%;
  margin: 1.6em auto;
  border: 0;
  border-bottom: 1px solid #334155;
}
.rr-body blockquote {
  margin: 1.1em 0 1.1em 1.2em;
  padding-inline-start: 0.9em;
  border-inline-start: 2px solid #4c6ef5;
  color: #cbd5e1;
}
.rr-body ul, .rr-body ol {
  margin: 1em 0 1em 1.6em;
  padding: 0;
}
.rr-body li {
  margin: 0.35em 0;
}
.rr-body a {
  color: #6ea8fe;
  text-decoration: underline;
}
.rr-body sup {
  font-size: 0.75em;
  line-height: 0;
}
"""


def preview_document(fragment_html: str, chapter_title: str = "", lang: str = "en") -> str:
    """Wrap a Royal Road HTML fragment in a Royal Road-styled reading preview."""
    header = ""
    if chapter_title and "<h2" not in fragment_html:
        header = '<div class="rr-ch-head"><h2>%s</h2></div>\n' % esc(chapter_title)
    return "\n".join([
        "<!DOCTYPE html>",
        '<html lang="%s">' % esc(lang),
        "<head>",
        '<meta charset="utf-8" />',
        '<meta name="viewport" content="width=device-width, initial-scale=1" />',
        "<style>%s</style>" % _RR_PREVIEW_CSS,
        "</head>",
        "<body>",
        '%s<div class="rr-body">\n%s\n</div>' % (header, fragment_html),
        "</body>",
        "</html>",
    ])
