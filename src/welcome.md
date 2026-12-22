# Writing on paper

This is a plain markdown file, shown on *A4 pages*. Put the cursor inside **this bold phrase** and the asterisks appear; move away and they go. The line you are on may grow past the right margin while they show, but no other line moves, and neither does the page break.

You can test that on a longer paragraph. The emphasis in this sentence, *which runs on for a while so that it is certain to cross from one line to the next*, has a marker on each end, and only the lines that hold a marker get longer. Links work the same way: [CodeMirror](https://codemirror.net) hides its address until you visit it, and a long address simply runs off the sheet for as long as you need to see it.

## Marks that hang in the margin

The `##` of a heading, the `>` of a quotation and the `-` of a list sit to the left of the text. They take no width from the line, so showing them moves nothing at all.

> Paper size, margins, typeface, spacing, first-line indents and justified text are under **Page setup**. Changing them reflows the whole text and the page count follows.

- Return starts a new paragraph, or the next list item.
- Shift and Return breaks the line inside a paragraph.
- [x] Tasks can be ticked with a click.
- [ ] This one is still open.

## Tables, HTML and pictures

A table is laid out as a table. Move the cursor into it, or click it, and its source opens in a box on top of the page. The box can be larger than the table and will cover some of the text below, which stays where it is. Press Escape or move the cursor out, and the table is drawn again.

| Paper | Width | Height | Common use |
|:------|------:|-------:|:-----------|
| A4    | 210 mm | 297 mm | Letters and manuscripts |
| A5    | 148 mm | 210 mm | Notebooks and booklets |
| *US Letter* | 216 mm | 279 mm | Letters in North America |

Embedded HTML behaves the same way. Here is a block of it:

<div style="display:flex; gap:16px; padding:14px 18px; background:#e4ecff; color:#17233f; border-radius:8px">
  <div style="font-size:34px; line-height:40px">¶</div>
  <div>
    <strong>A note in HTML</strong><br>
    This is a <code>div</code> with inline styles. It is six lines of source or more, and three lines on the page.
  </div>
</div>

Small inline tags are treated like emphasis, so H<sub>2</sub>O, x<sup>2</sup> and <kbd>Esc</kbd> show their tags only when you are next to them.

<!-- A comment takes no space on the page. It shows as a small tag in the margin, and does not print. -->

## Page breaks

Paragraphs split across pages between lines, never leaving a single line alone at the top or bottom. A heading stays with the text after it. To force a new page, put `\newpage` on a line of its own, as has been done after this paragraph.

\newpage

## Code

Fences are hidden until the cursor is in the block, and their lines serve as its padding.

```js
const pages = Math.ceil(text.height / sheet.height)
console.log(`${pages} pages so far`)
```

---

The counter in the corner shows how much you have written, in pages. Choose **New** when you are ready for an empty sheet.
