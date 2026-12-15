# Size pictures and videos in notes

Add a size after a pipe inside an embed. In a Markdown image it goes inside the square brackets. Use a separate part for alignment and for each dimension. Other parts stay in the caption.

- `![[photo.png|The tower at dusk|60vh|center]]` centres the picture at 60% of the window height.
- `![The tower at dusk|50%](photo.png)` uses half the available text width.
- `![[photo.png|50%x60vh|right]]` fits inside both limits. The picture keeps its shape.
- `![[photo.png|300]]` and `![[photo.png|300x200]]` use Obsidian's own pixel sizes.
- In a table, escape each pipe, as in `![[photo.png\|50%\|left]]`.

Use `small`, `medium`, `large` or `full` for 25%, 50%, 75% or 100% of the available width. Align with `left`, `center` or `right`. These words only count as instructions when they occupy a whole part. “A small boat” stays a caption.

A positive number with `vh` sets the height. Other units set the width. Use `w=` or `h=` to choose explicitly, as in `w=40vw|h=50%`. A width in `%` is relative to the space in the note. A height in `%` is relative to the window height. Use `px` for pixels, `em` for the local font size and `rem` for the root font size. Each unit of `vw`, `vh`, `vmin` or `vmax` is one percent of the window's width, height, shorter side or longer side respectively.

## Defaults

Set the text property `image-size` on a note to a value like `60vh center`. Separate instructions with spaces or pipes. A link overrides the note, which overrides folder rules. Width and height travel together. Alignment is independent, so a centred note can have a half-width picture that is still centred.

A stored rule follows the actual picture even if the link only names the file. A shown rule follows the note containing the link, including when you embed that note elsewhere. Deeper folders win. At equal depth, stored wins, then the last matching rule wins. Turn on recursion to include subfolders. Web pictures can follow shown rules.

Choose **at most** to shrink large pictures while leaving small ones at their own size. **always** can enlarge small pictures too. Sizes in links and note properties can enlarge pictures. The available space still limits the result.
