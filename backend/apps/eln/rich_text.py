# ruff: noqa: E501  (ported verbatim from abspace eln/rich_text.py)
"""Rich text of the experiments (Procedure, Notes, Reference): HTML limited to what the page editor makes.

Every value is rebuilt from scratch on the way in: the input is parsed and only the allowed tags and
attributes are written out again, with the text escaped. Nothing of the input reaches the output without
passing through here, so scripts, event handlers, styles that load things and unknown tags cannot get in.
Text outside any block (the first line typed in an empty editor) goes in a paragraph, so what is stored
always has tags and cleaning it again changes nothing. Inline tags around blocks (a pasted <a href><h3>Title
</h3></a>) go on inside each of them, as the browser shows them. Plain text (no HTML tags and no escaped
characters, e.g. from the API or an old client) becomes paragraphs, as it looked before: telling it apart is
a guess, but the page editor always sends HTML.
"""

import html
import re
from html.parser import HTMLParser

# Tag -> the tag written out (b/i/strike come from the browser's editing commands, h1 is the page title)
_TAGS = {
    "p": "p",
    "div": "div",
    "br": "br",
    "strong": "strong",
    "b": "strong",
    "em": "em",
    "i": "em",
    "u": "u",
    "ins": "u",
    "s": "s",
    "strike": "s",
    "del": "s",
    "sub": "sub",
    "sup": "sup",
    "span": "span",
    "font": "span",
    "a": "a",
    "ul": "ul",
    "ol": "ol",
    "li": "li",
    "h1": "h2",
    "h2": "h2",
    "h3": "h3",
    "h4": "h4",
    "h5": "h4",
    "h6": "h4",
    "blockquote": "blockquote",
    "table": "table",
    "thead": "thead",
    "tbody": "tbody",
    "tr": "tr",
    "th": "th",
    "td": "td",
}
_VOID = {"br"}
_INLINE = {"strong", "em", "u", "s", "sub", "sup", "span", "a", "br"}  # the rest are blocks
# Dropped with everything inside them
_DROPPED = {
    "script",
    "style",
    "template",
    "iframe",
    "object",
    "embed",
    "noscript",
    "svg",
    "math",
    "head",
    "title",
    "textarea",
    "select",
    "button",
}
_HTML_VOID = {
    "area",
    "base",
    "br",
    "col",
    "embed",
    "hr",
    "img",
    "input",
    "link",
    "meta",
    "param",
    "source",
    "track",
    "wbr",
}  # never have an end tag: nothing inside them to drop
MAX_DEPTH = 32  # tags nested deeper lose the tag and keep their text: the cleaning stays linear, the page light
_BLOCKS = {"p", "div", "h2", "h3", "h4", "li", "td", "th"}  # may carry text-align
_LINK_SCHEMES = ("http://", "https://", "mailto:")
_ALIGN = {"left", "right", "center", "justify"}
_COLOR = re.compile(
    r"#[0-9a-f]{3}|#[0-9a-f]{6}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(,\s*(0|1|0?\.\d+)\s*)?\)",
    re.I,
)
_SPAN = re.compile(r"[1-9]\d?")  # colspan / rowspan: 1-99
_REAGENT = re.compile(
    r"(?:[cs]|k[td]?)"
    r"(?:\d{1,9}|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})"
)  # <span data-reagent="c12">: a reagent of the tables in the procedure (27/11); ChemELN rows have
# UUIDs: c<uuid> a stoichiometry row, s<uuid> a solvent, k/kt/kd<uuid> a condition, its temperature, its time
_ENTITY = re.compile(
    r"&(#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);", re.I
)  # "&amp;", "&nbsp;": the editor's HTML
# Tag names that make the input HTML ("T<Tmax and T>Tmin" in plain text is not a tag)
_HTML_NAMES = (
    set(_TAGS)
    | _DROPPED
    | _HTML_VOID
    | {
        "html",
        "body",
        "section",
        "article",
        "header",
        "footer",
        "pre",
        "code",
        "small",
        "big",
        "caption",
        "colgroup",
        "tfoot",
        "dl",
        "dt",
        "dd",
        "label",
        "nav",
        "main",
        "aside",
        "figure",
        "mark",
        "abbr",
        "cite",
        "q",
        "kbd",
        "var",
        "samp",
        "time",
        "center",
    }
)
_NORMAL_WEIGHT = {
    "normal",
    "400",
    "lighter",
}  # <b style="font-weight:normal">: the wrapper of a Google Docs paste
# What is stored (the longest procedure so far is ~2000 characters). Lower than it could be: the cleaning takes
# about 0.6 s per 100,000 characters of the worst input, in a server with one worker
MAX_LENGTH = 100_000
MAX_INPUT_LENGTH = (
    MAX_LENGTH * 3 // 2
)  # what is sent, before the cleaning drops styles and unknown tags


class TextTooLong(ValueError):
    """What would be stored is longer than MAX_LENGTH (the cleaning stops there)."""


def _style(tag: str, attrs: dict[str, str]) -> str:
    """The style kept for the tag: text-align on blocks, colour and highlight on spans."""
    kept = {}
    for decl in (attrs.get("style") or "").split(";"):
        name, _, value = decl.partition(":")
        name, value = name.strip().lower(), value.strip().lower().removesuffix("!important").strip()
        if name == "text-align" and tag in _BLOCKS and value in _ALIGN:
            kept[name] = value
        elif name in ("color", "background-color") and tag == "span" and _COLOR.fullmatch(value):
            kept[name] = value
    align = (attrs.get("align") or "").strip().lower()
    if tag in _BLOCKS and align in _ALIGN:
        kept.setdefault("text-align", align)
    color = (attrs.get("color") or "").strip().lower()  # <font color>
    if tag == "span" and _COLOR.fullmatch(color):
        kept.setdefault("color", color)
    return "; ".join(f"{k}: {v}" for k, v in kept.items())


def _weight(attrs: dict[str, str]) -> str | None:
    """The font-weight in the style (the last one counts, as in CSS)."""
    weight = None
    for decl in (attrs.get("style") or "").split(";"):
        name, _, value = decl.partition(":")
        if name.strip().lower() == "font-weight":
            weight = value.strip().lower().removesuffix("!important").strip()
    return weight


def _link(href: str | None) -> str | None:
    href = (href or "").strip()
    return (
        href
        if href.lower().startswith(_LINK_SCHEMES) and not re.search(r"[\s\x00-\x1f]", href)
        else None
    )


class _Cleaner(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.out: list[str] = []
        self.size = 0  # characters in out
        self.open: list[tuple[str, str]] = []  # (tag, start tag) written out and not closed yet
        self.open_ids: set[int] = set()
        # Inline tags around blocks (<strong><p>a</p><p>b</p></strong>): reopened in each block that has text
        self.carried: list[tuple[str, str]] = []
        self.carried_ids: set[int] = set()
        self.skipping: list[str] = []  # inside a dropped element
        # Known tags left out (a span without colour, bold that is not bold, a link without an address): (tag,
        # depth). Their end tag ends them, not the real tag of the same name around them
        self.left_out: list[tuple[str, int]] = []
        self.text = False
        self.tags = False  # the input had HTML tags (it is HTML, not plain text)
        self.loose: int | None = (
            None  # where the paragraph opened here for text outside any block starts in out
        )
        self.written = False  # that paragraph has text or a line break

    def _emit(self, text: str):
        self.out.append(text)
        self.size += len(text)
        if self.size > MAX_LENGTH:
            raise TextTooLong  # no need to go on (the tags carried make more output than input)

    def _write(self, entry: tuple[str, str]):
        self._emit(entry[1])
        self.open.append(entry)
        self.open_ids.add(id(entry))

    def _close(self):
        entry = self.open.pop()
        self.open_ids.discard(id(entry))
        self._emit(f"</{entry[0]}>")
        self._forget_left_out()
        if not self.open:
            self.loose = None

    def _leave_out(self, tag: str):
        if len(self.left_out) < 4 * MAX_DEPTH:  # beyond, an end tag closes the real one (as before)
            self.left_out.append((tag, len(self.open)))

    def _forget_left_out(self):
        # Those inside an element just closed (the list goes by depth: each one is added at the current depth)
        while self.left_out and self.left_out[-1][1] > len(self.open):
            self.left_out.pop()

    def _inline(self):
        # Text and inline tags outside any block go in a paragraph, and inside the inline tags carried
        if not self.open:
            self.loose = len(self.out)
            self.written = False
            self._write(("p", "<p>"))
        for entry in self.carried:
            if id(entry) not in self.open_ids and len(self.open) < MAX_DEPTH:
                self._write(entry)

    def _block(self):
        # A block ends the paragraph opened for the loose text before it (left out when it has nothing); the
        # inline tags open in that paragraph go on inside the block
        if self.loose is None:
            return
        for entry in self.open[1:]:
            if id(entry) not in self.carried_ids and len(self.carried) < MAX_DEPTH:
                self.carried.append(entry)
                self.carried_ids.add(id(entry))
        if self.written:
            while self.open:
                self._close()
        else:
            self.size -= sum(len(text) for text in self.out[self.loose :])
            del self.out[self.loose :]
            self.open.clear()
            self.open_ids.clear()
            self._forget_left_out()
        self.loose = None

    def handle_comment(self, data):
        self.tags = True

    def handle_decl(self, decl):
        self.tags = True

    def handle_pi(self, data):
        self.tags = True

    def unknown_decl(self, data):
        self.tags = True

    def handle_starttag(self, tag, attrs):
        self.tags = self.tags or tag in _HTML_NAMES
        if tag in _DROPPED:
            if tag not in _HTML_VOID:
                self.skipping.append(tag)
            return
        if self.skipping:
            return
        out_tag = _TAGS.get(tag)
        if out_tag is None:
            return  # unknown tag: its text stays, the tag goes
        values = {k.lower(): v for k, v in attrs if v is not None}
        parts = [out_tag]
        if out_tag == "a":
            href = _link(values.get("href"))
            if href is None:
                self._leave_out(out_tag)
                return
            parts.append(
                f'href="{html.escape(href, quote=True)}" target="_blank" rel="noopener noreferrer"'
            )
        if out_tag in ("td", "th"):
            for name in ("colspan", "rowspan"):
                if _SPAN.fullmatch((values.get(name) or "").strip()):
                    parts.append(f'{name}="{values[name].strip()}"')
        style = _style(out_tag, values)
        if style:
            parts.append(f'style="{html.escape(style, quote=True)}"')
        reagent = (values.get("data-reagent") or "").strip() if out_tag == "span" else ""
        if _REAGENT.fullmatch(reagent):
            parts.append(f'data-reagent="{reagent}"')
        if out_tag == "span" and not style and not _REAGENT.fullmatch(reagent):
            self._leave_out(out_tag)
            return  # a span without colour is just noise
        if out_tag == "strong" and _weight(values) in _NORMAL_WEIGHT:
            self._leave_out(out_tag)
            return  # bold that is not bold
        if out_tag in _INLINE:
            self._inline()
        else:
            self._block()
        start = f"<{' '.join(parts)}>"
        if out_tag in _VOID:
            self._emit(start)
            self.written = True
        elif len(self.open) < MAX_DEPTH:  # too deep: its text stays, the tag goes
            self._write((out_tag, start))

    def handle_startendtag(self, tag, attrs):
        if tag in _DROPPED:  # <svg/>: empty, nothing after it is inside it
            self.tags = True
            return
        self.handle_starttag(tag, attrs)
        if _TAGS.get(tag) not in _VOID and not self.skipping:
            self.handle_endtag(tag)

    def handle_endtag(self, tag):
        self.tags = self.tags or tag in _HTML_NAMES
        if self.skipping:
            if tag == self.skipping[-1]:
                self.skipping.pop()
            return
        out_tag = _TAGS.get(tag)
        if out_tag is None or out_tag in _VOID:
            return
        at = next(
            (i for i in range(len(self.open) - 1, -1, -1) if self.open[i][0] == out_tag), None
        )
        # The innermost of that name may be one left out (deeper than the open one): it just ends
        out = next(
            (i for i in range(len(self.left_out) - 1, -1, -1) if self.left_out[i][0] == out_tag),
            None,
        )
        if out is not None and self.left_out[out][1] > (-1 if at is None else at):
            del self.left_out[out]
            return
        if at is None or id(self.open[at]) in self.carried_ids:
            # The end of a carried tag: the blocks after it no longer get it
            for i in range(len(self.carried) - 1, -1, -1):
                if self.carried[i][0] == out_tag:
                    self.carried_ids.discard(id(self.carried.pop(i)))
                    break
        if at is not None:
            while len(self.open) > at:  # closes what was left open inside it
                self._close()

    def handle_data(self, data):
        if self.skipping:
            return
        if data.strip():
            self.text = True
            self._inline()
            self.written = True
        self._emit(html.escape(data, quote=False))

    def result(self) -> str:
        self.close()
        while self.open:
            self._close()
        return "".join(self.out)


def text_to_html(text: str | None) -> str | None:
    """Plain text as paragraphs: blank lines separate them, single line breaks stay."""
    if text is None or not text.strip():
        return None
    text = text.replace("\r\n", "\n").replace("\r", "\n").strip("\n")
    return "".join(
        "<p>" + "<br>".join(html.escape(line, quote=False) for line in para.split("\n")) + "</p>"
        for para in re.split(r"\n[ \t]*\n", text)
    )


def clean_rich_text(value: str | None) -> str | None:
    """The value to store: allowed HTML only, None when nothing readable is left. TextTooLong when it
    would be longer than MAX_LENGTH."""
    if value is None:
        return None
    value = value.replace("\x00", "")  # the database does not take it
    cleaner = _Cleaner()
    cleaner.feed(value)
    out = cleaner.result()
    # No HTML tags and no escaped characters: plain text, whose line breaks matter ("T<Tmax" and "R&D;" too)
    if not cleaner.tags and not any(
        html.unescape(m.group()) != m.group() for m in _ENTITY.finditer(value)
    ):
        out = text_to_html(value)
        if out is not None and len(out) > MAX_LENGTH:
            raise TextTooLong
        return out
    if not cleaner.text and "<table" not in out:
        return None  # only empty paragraphs and line breaks
    return out


class _Text(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []

    def handle_starttag(self, tag, attrs):
        if tag == "br" or tag in ("p", "div", "h2", "h3", "h4", "blockquote", "tr", "li"):
            self.parts.append("\n")
        if tag == "li":
            self.parts.append("- ")
        elif tag in ("td", "th"):
            self.parts.append("\t")

    def handle_data(self, data):
        self.parts.append(data)


def html_to_text(value: str | None) -> str | None:
    """What is stored as plain text (an Excel cell): a line for each paragraph, list item or table row."""
    if not value:
        return None
    parser = _Text()
    parser.feed(value)
    parser.close()
    lines = (
        re.sub(r"[ \xa0]+", " ", line).strip(" \t") for line in "".join(parser.parts).split("\n")
    )
    return "\n".join(line for line in lines if line) or None
