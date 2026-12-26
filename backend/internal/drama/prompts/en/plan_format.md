# Episode planning formatting (standard episode structure)

## Input variables

- `draft_md`: the episode outline written in the previous step. It is the only source of content for this step.
- `batch_from` and `batch_to`: the first and last source unit of this batch. Every unit number must fall inside this range.
- `validation_error`: if present, validation feedback from the previous attempt. Use it only to correct the complete result.

## Task of this step

Reshape the outline into the standard episode structure `episodes`. This step only reorders entries and fills in fields: do not rewrite titles, synopses, hooks or cliffhangers, and do not add or remove episodes.

## Prompt body

Return a single JSON object. The `episodes` array follows episode order; each episode carries a title, a synopsis, an opening hook, an ending cliffhanger, and the source-unit range it covers.

- The unit range comes from the start and end unit numbers written in the outline; both are positive integers inside this batch.
- The first episode starts at the batch start; the last episode ends at the batch end.
- An episode may only start at the previous episode's end unit or at that unit plus one: never go backwards, skip a unit or fall outside the batch.
- At most sixty episodes per batch, and no field may be empty.

## Output JSON Schema

```json
{"type":"object","additionalProperties":false,"required":["episodes"],"properties":{"episodes":{"type":"array","minItems":1,"maxItems":60,"items":{"type":"object","additionalProperties":false,"required":["title","synopsis","hook","cliffhanger","unit_from","unit_to"],"properties":{"title":{"type":"string","minLength":1},"synopsis":{"type":"string","minLength":1},"hook":{"type":"string","minLength":1},"cliffhanger":{"type":"string","minLength":1},"unit_from":{"type":"integer","minimum":1},"unit_to":{"type":"integer","minimum":1}}}}}}
```

## Validation rules

Return exactly one JSON object: no code fences, no null, no unknown fields. It must cover the input unit range contiguously and in order; validation feedback may only be used to correct the complete result.
