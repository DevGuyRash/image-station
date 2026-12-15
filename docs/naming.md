# Naming patterns

A pattern is ordinary text with tokens in braces. The file extension is kept automatically.

| Token                    | Becomes                                                                     |
| ------------------------ | --------------------------------------------------------------------------- |
| `{name}`                 | The current file name without its extension                                 |
| `{note}`                 | The note that shows the picture first, or the folder name when no note does |
| `{folder}`               | The folder that holds the picture                                           |
| `{date}`                 | Today, as `2026-01-31`                                                      |
| `{time}`                 | Now, as `14-05-09`                                                          |
| `{n}`                    | A counter starting at 1. `{nn}` and `{nnn}` pad it to two or three digits   |
| `{width}` and `{height}` | The picture's size in pixels                                                |

Characters a file name cannot hold become `-`. A name that is already taken gets a number added.
