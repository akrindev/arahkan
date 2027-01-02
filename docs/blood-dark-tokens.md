# Blood-dark Dashboard tokens

The Web Dashboard defines the palette in [styles.css](../apps/web/web/styles.css). Native adapters can resolve the same roles against their active Light or Dark appearance using the semantic slots in Blood 0.0.28 `ui.tokens`. The adapter supplies the RGB values below for those slots.

| Dashboard role | Web CSS | Light | Dark | Native role |
| --- | --- | --- | --- | --- |
| Canvas | `--canvas` | `#F4F3EE` | `#0B0909` | `Tone.Sunken` |
| Sidebar | `--sidebar` | `#EEECE5` | `#100D0D` | `Tone.Base` |
| Surface | `--surface` | `#FFFFFF` | `#131010` | `Tone.Raised` |
| Elevated surface and hover | `--elevated` | `#FBFAF7` | `#1B1515` | `Tone.Overlay` |
| Selection surface | `--selected` | `#F5E5E4` | `#29181A` | `Tone.Selected` |
| Divider | `--divider` | `#DDD5CB` | `#2B2424` | Adapter separator |
| Control outline | `--control` | `#8A796D` | `#776565` | Adapter control outline |
| Primary text | `--text` | `#1A1313` | `#F3EFE6` | `Ink.Text`, `Ink.Title` for emphasis |
| Secondary text | `--muted` | `#5C5149` | `#B3A89F` | `Ink.Quiet` |
| Primary action fill | `--crimson` | `#C8102E` | `#E01E32` | Adapter accent fill |
| Selection, links, focus and errors | `--accent` | `#B30D28` | `#FF5A6A` | `Ink.Accent`, `Ink.Link`, `Ink.Danger`, adapter focus ring |
| Text on primary action | `--on-crimson` | `#FFFFFF` | `#FFFFFF` | Adapter foreground on accent fill |
| Ready | `--ready` | `#2B752F` | `#8FC97F` | `Ink.Ok` |
| Warning and stale data | `--warning` | `#8A5A00` | `#E8B44A` | `Ink.Warn` |
| Informational and loading | `--info` | `#365890` | `#9DB8E8` | Adapter informational ink |
| Provider logo accent | `--logo-accent` | `#A74627` | `#ED9B76` | Adapter Provider logo ink |
| Remaining Quota Window hatching | `--quota-hatch` | `#DBBFC0` | `#342124` | Adapter meter hatch |

Use `FontSlot.Ui` for explanatory text, `FontSlot.Mono` for compact labels and commands, and `FontSlot.Numeric` for tabular values. On Web, these roles use the system sans-serif and monospace fonts. Use a 4 px spacing scale, 2 px meter radii, 6 px control radii, 8 px panel radii, and an offset 2 px focus ring. Keep status labels available with each icon. Use a 160 ms opacity and position change for status and value updates. Present the same state without movement when reduced motion is enabled.
