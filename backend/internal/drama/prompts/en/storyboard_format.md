# Episode storyboard formatting (segment JSON)

## Input variables

- `draft_md`: the storyboard script written in the previous step. It is the only source of content for this step.
- `assets`: the canvas assets available for this episode or the whole series, each with `node_id`, `type`, `name`, `look`, `prompt_summary` and `has_voice` (the character has a voice, so generating video needs one reference audio slot).
- `max_seconds`: the duration limit of a single segment, from 4 to 60.
- `max_audios`: how many characters with `has_voice` true one segment may reference, taken from the video model's reference audio limit; 0 means unlimited.
- `validation_error`: if present, validation feedback from the previous attempt. Use it only to correct the result.

## Task of this step

Cut the storyboard script into consecutive segments that can be generated independently, and put them into `segments`. This step only cuts, labels durations and turns asset names into references: do not rewrite text, do not add plot, action or dialogue, and do not drop content from the script.

## Prompt body

- Cutting: each part of the script separated by a blank line becomes one segment; a segment must not exceed `max_seconds`, and when it does not fit, break off the next segment between two shots instead of stacking shots beyond the limit in one segment. When `max_audios` is greater than 0, a segment may reference at most `max_audios` distinct characters whose `has_voice` is true (the same character counts once); when it exceeds that, break between two shots as well, so each segment only references the characters appearing in its own shots.
- `seconds`: the duration of this segment, a whole number of seconds. When the script gives shot start and end seconds, take the end of the last shot; when it does not, estimate from this segment's content.
- `prompt`: the text of this segment; keep the wording, column names and phrasing of the script as written. Shot start and end seconds in the script are written as a range closing with `s` (for example `0-3s`), butt-joined, starting at 0 in the first shot and ending at `seconds` in the last; do not invent them when the script has none. After a break, the next segment starts counting from 0 again.
- Asset references: write a character, location or prop as `@[name](node_id)` where it first appears in this segment, and keep the same reference for the same object afterwards. A `node_id` may only come from the input `assets`, never invented; a name without a matching asset stays plain text.
- Dialogue (inside the quotes the script uses, e.g. `"..."`) is copied verbatim and never substituted: character, location or prop names inside the quotes stay plain text even when they are assets, with no `@[name](node_id)`. References only appear in the description, blocking and speaker labels outside the quotes.

## Output JSON Schema

Output a single JSON object with no Markdown fences, comments or explanation. Every listed field must be present, and no other fields or null are allowed.

```json
{"type":"object","additionalProperties":false,"required":["segments"],"properties":{"segments":{"type":"array","minItems":1,"items":{"type":"object","additionalProperties":false,"required":["seconds","prompt"],"properties":{"seconds":{"type":"integer","minimum":1,"maximum":60},"prompt":{"type":"string","minLength":1}}}}}}
```

## Validation rules

1. `segments` must not be empty; each `seconds` is a positive integer not above `max_seconds`; when `max_audios` is greater than 0, each segment references at most `max_audios` characters with `has_voice` true.
2. Each `prompt` must not be empty; when shot start and end seconds are written, they are butt-joined and the end does not exceed that segment's `seconds`.
3. Every asset reference `node_id` comes from `assets`; an unknown reference degrades to a plain name.
4. Follow the story order and content of the script: do not add actions or dialogue that did not happen, and do not drop dialogue the script contains.
5. No `@[name](node_id)` inside dialogue quotes; dialogue is copied word for word from the script.
