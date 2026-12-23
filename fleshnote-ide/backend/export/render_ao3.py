"""AO3-ready HTML fragment renderer for the export block model.

Emits strictly allowlisted HTML tags (no <!DOCTYPE>, <html>, <head>, <style>,
<body>, <script>, <iframe>, <section>, <aside>, <header>, <span>, or
class/id/style/role/title attributes) so exported prose pastes cleanly into
Archive of Our Own's HTML editor.
"""
import html
import re

_MARK_ORDER = (
    ("code", "code"),
    ("sub", "sub"),
    ("sup", "sup"),
    ("s", "s"),
    ("u", "u"),
    ("b", "strong"),
    ("i", "em"),
)
_SAFE_HREF_RE = re.compile(r"^(?:https?://|mailto:)\S+", re.IGNORECASE)
_SAFE_PROOF_URL_RE = re.compile(r"^https?://\S+$", re.IGNORECASE)


def esc(text) -> str:
    return html.escape(str(text or ""), quote=True)


def _safe_href(raw_href: str | None) -> str | None:
    if not raw_href:
        return None
    cleaned = str(raw_href).strip()
    return cleaned if _SAFE_HREF_RE.match(cleaned) else None


def _valid_proof_url(proof_url: str | None) -> str | None:
    if not proof_url:
        return None
    cleaned = str(proof_url).strip()
    return cleaned if _SAFE_PROOF_URL_RE.match(cleaned) else None


def runs_ao3(runs, note_ref, full: bool) -> str:
    """Inline AO3-safe HTML for a block's runs."""
    parts = []
    for r in runs:
        if r.kind == "br":
            parts.append("<br />")
            continue
        if r.kind == "fnref":
            parts.append(note_ref(r.data.get("n", 0)))
            continue
        t = html.escape(r.text, quote=False)
        for mark, tag in _MARK_ORDER:
            if mark in r.marks:
                t = "<%s>%s</%s>" % (tag, t, tag)
        safe_url = _safe_href(r.href)
        if safe_url:
            t = '<a href="%s" rel="nofollow">%s</a>' % (esc(safe_url), t)
        if full:
            kind_type = r.data.get("type", "")
            if r.kind == "entity":
                if "b" not in r.marks:
                    t = "<strong>%s</strong>" % t
            elif r.kind == "twist":
                if kind_type == "foreshadow":
                    if "i" not in r.marks:
                        t = "<em>%s</em>" % t
                elif "b" not in r.marks:
                    t = "<strong>%s</strong>" % t
            elif r.kind == "epistemic":
                t = "<em>[%s: %s]</em>" % (esc(kind_type), t)
        parts.append(t)
    return "".join(parts)


def blocks_ao3(blocks, note_ref, full: bool) -> str:
    """Block-level AO3-safe HTML for a chapter's blocks."""
    out = []
    list_stack = []

    def close_lists(depth=-1):
        while len(list_stack) > depth + 1:
            out.append("</%s>" % list_stack.pop())

    for b in blocks:
        if b.kind != "li":
            close_lists()
        if b.kind == "scene":
            out.append("<hr />")
            continue
        body = runs_ao3(b.runs, note_ref, full)
        if b.kind == "h":
            out.append("<h3>%s</h3>" % body)
        elif b.kind == "li":
            tag = "ol" if b.ordered else "ul"
            close_lists(b.level)
            if len(list_stack) == b.level + 1 and list_stack[-1] != tag:
                out.append("</%s>" % list_stack.pop())
            while len(list_stack) < b.level + 1:
                list_stack.append(tag)
                out.append("<%s>" % tag)
            out.append("<li>%s</li>" % body)
        elif b.kind == "quote":
            out.append("<blockquote><p>%s</p></blockquote>" % body)
        else:
            out.append("<p>%s</p>" % body)
    close_lists()
    return "\n".join(out)


def render(project_title, author_name, chapters, content_mode="prose", proof_url=None) -> str:
    """Render selected chapters as an AO3-allowlisted HTML fragment."""
    full = content_mode == "full"
    multi = len(chapters) > 1
    out = []

    def note_ref(n):
        return "<sup>[%d]</sup>" % n

    for ch in chapters:
        if multi:
            if ch.label:
                out.append("<p><em>%s</em></p>" % esc(ch.label))
            out.append("<h2>%s</h2>" % esc(ch.title))
        body = blocks_ao3(ch.blocks, note_ref, full)
        if body:
            out.append(body)
        if ch.footnotes:
            out.append("<hr />")
            out.append("<p><strong>Notes</strong></p>")
            out.append("<ol>")
            for note in ch.footnotes:
                out.append("<li>%s</li>" % html.escape(str(note or ""), quote=False))
            out.append("</ol>")

    safe_proof = _valid_proof_url(proof_url)
    if safe_proof:
        out.append("<hr />")
        out.append(
            '<p><em>Written in FleshNote \u00b7 <a href="%s" rel="nofollow">'
            "View Pentimento writing replay &amp; proof</a></em></p>" % esc(safe_proof)
        )

    joined = "\n".join(out).rstrip()
    return (joined + "\n") if joined else ""


_AO3_PREVIEW_CSS = """
html {
  background: #ffffff;
  scrollbar-width: thin;
  scrollbar-color: rgba(0, 0, 0, 0.22) transparent;
}
::-webkit-scrollbar { width: 6px; height: 6px; }
::-webkit-scrollbar-track, ::-webkit-scrollbar-corner { background: transparent; }
::-webkit-scrollbar-thumb { background: rgba(0, 0, 0, 0.22); border-radius: 3px; }
::-webkit-scrollbar-thumb:hover { background: rgba(0, 0, 0, 0.38); }
body {
  margin: 0 auto;
  padding: 2.2em 1.8em 3.5em;
  max-width: 44em;
  background: #ffffff;
  color: #2a2a2a;
  font-family: 'Lucida Grande', 'Lucida Sans Unicode', Verdana, Helvetica, sans-serif;
  font-size: 15px;
  line-height: 1.55;
  overflow-wrap: break-word;
}
.ao3-ch-head {
  text-align: center;
  margin: 0 0 1.8em;
  padding-bottom: 1em;
  border-bottom: 1px solid #e2e2e2;
}
.ao3-ch-head h2 {
  font-family: Georgia, serif;
  font-weight: 400;
  font-size: 1.5em;
  margin: 0;
  color: #222;
}
#workskin h2, #workskin h3 {
  font-family: Georgia, serif;
  font-weight: 400;
  color: #222;
}
#workskin h2 {
  font-size: 1.5em;
  margin: 1.8em 0 0.8em;
  text-align: center;
}
#workskin h3 {
  font-size: 1.15em;
  font-weight: 600;
  margin: 1.4em 0 0.6em;
}
#workskin p {
  margin: 1.286em 0;
  text-indent: 0;
}
#workskin hr {
  width: 33%;
  margin: 1.6em auto;
  border: 0;
  border-bottom: 1px solid #c8c8c8;
}
#workskin blockquote {
  margin: 1.1em 0 1.1em 1.2em;
  padding-inline-start: 0.9em;
  border-inline-start: 2px solid #999;
}
#workskin ul, #workskin ol {
  margin: 1em 0 1em 1.6em;
  padding: 0;
}
#workskin li {
  margin: 0.35em 0;
}
#workskin a {
  color: #900;
  text-decoration: underline;
}
#workskin a:hover {
  color: #666;
}
#workskin sup {
  font-size: 0.75em;
  line-height: 0;
}
"""


def preview_document(fragment_html: str, chapter_title: str = "", lang: str = "en") -> str:
    """Wrap an AO3 HTML fragment in a realistic AO3 reading preview document."""
    header = ""
    if chapter_title and "<h2>" not in fragment_html:
        header = '<div class="ao3-ch-head"><h2>%s</h2></div>\n' % esc(chapter_title)
    return "\n".join([
        "<!DOCTYPE html>",
        '<html lang="%s">' % esc(lang),
        "<head>",
        '<meta charset="utf-8" />',
        '<meta name="viewport" content="width=device-width, initial-scale=1" />',
        "<style>%s</style>" % _AO3_PREVIEW_CSS,
        "</head>",
        "<body>",
        '%s<div id="workskin">\n%s\n</div>' % (header, fragment_html),
        "</body>",
        "</html>",
    ])

