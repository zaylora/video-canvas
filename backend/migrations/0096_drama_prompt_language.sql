-- 短剧提示词加语言维度。
--
-- 英文成片项目原先只能吃编译进二进制的英文正文：运营在后台看不到、也改不了，
-- 每条预设和每份个人提示词都只有中文一份。这次把语言变成表里的一个维度：
-- 同一环节中英文各有一条「标准版」，一个项目只能选与自身成片语言一致的那份。
--
-- 三处表结构：
--   1. drama_prompt_presets 加 language（默认 zh，存量行语义不变）；
--      同名唯一索引加上语言，中英文各可以有一个「标准版」。
--   2. drama_prompt_preset_groups 主键从 step 换成 (step, language)，
--      外键跟着变成 (step, language, default_id) → (step, language, id)。
--   3. drama_prompts（个人提示词）加 language，本人同一环节中英文各能存一份同名提示词。

ALTER TABLE drama_prompt_presets ADD COLUMN IF NOT EXISTS language varchar(8) NOT NULL DEFAULT 'zh';

DROP INDEX IF EXISTS uq_drama_preset_name;
CREATE UNIQUE INDEX IF NOT EXISTS uq_drama_preset_name
    ON drama_prompt_presets (step, language, name) WHERE status <> 'archived';

-- 分组表的外键要引用 (step, language, id)，先把它补成唯一索引
CREATE UNIQUE INDEX IF NOT EXISTS uq_drama_preset_step_lang_id
    ON drama_prompt_presets (step, language, id);

ALTER TABLE drama_prompt_preset_groups DROP CONSTRAINT IF EXISTS fk_drama_preset_default;
ALTER TABLE drama_prompt_preset_groups ADD COLUMN IF NOT EXISTS language varchar(8) NOT NULL DEFAULT 'zh';
ALTER TABLE drama_prompt_preset_groups DROP CONSTRAINT IF EXISTS drama_prompt_preset_groups_pkey;
ALTER TABLE drama_prompt_preset_groups ADD PRIMARY KEY (step, language);
ALTER TABLE drama_prompt_preset_groups ADD CONSTRAINT fk_drama_preset_default
    FOREIGN KEY (step, language, default_id) REFERENCES drama_prompt_presets (step, language, id);

ALTER TABLE drama_prompts ADD COLUMN IF NOT EXISTS language varchar(8) NOT NULL DEFAULT 'zh';
DROP INDEX IF EXISTS uk_drama_prompt_name;
CREATE UNIQUE INDEX IF NOT EXISTS uk_drama_prompt_name
    ON drama_prompts (user_id, step, language, name);

-- 英文内置预设：正文直接取编译进二进制的英文正文（prompts/body/*.en.md），
-- 运营在这条上面改，改坏了还能用「复制原内置」拿回原稿。
WITH seed(step, name, description, body) AS (
    VALUES
    ('plan', 'Standard', '内置英文正文，可直接用于英文成片项目', $drama_body$Plan shootable short-drama episodes in the order of the source events. Keep the original motivations, causality and the basis of key dialogue. Every episode needs a title, a synopsis, an opening hook and an ending cliffhanger, plus the exact source units it covers. Connect to the previous episode's cliffhanger, and use the official names from the registered cast list.

One batch covers at most sixty episodes and must cover every unit of this batch continuously; one unit may be split across several episodes. Units may only move forward from episode to episode — never backwards, never skipped, never out of range. Do not spend source material that belongs to the next batch.

Everything is written in English: episode titles, synopses, opening hooks and ending cliffhangers. Character and place names keep the official spelling from the character notes; do not translate or transliterate them.

The episode count is not fixed in advance. Judge it by how much story the batch actually holds and by the per-episode length; never compress the source to hit a round number, and never stretch it by padding.$drama_body$),
    ('scripts', 'Standard', '内置英文正文，可直接用于英文成片项目', $drama_body$The cast list on the canvas is live: where it conflicts with the character notes, the cast list wins. Use the official names; fold new nicknames into aliases. The source text for this episode is the adaptation basis. The opening hook and the ending cliffhanger have already been decided by the episode plan. If the previous episode has no script yet, pick up from its synopsis and cliffhanger.

You write exactly one episode per call. Whatever the source is — a novel, a synopsis or an existing script — the output must be a shootable script, not a novel digest and not a retelling. Write the complete episode in English around this episode's synopsis, sized to the given episode length, and make the opening hook, the conflict, the development and the closing hook explicit.

Split scenes by location and time; one scene holds one location. Name the characters present at the top of every scene. Action and image lines may only contain what a camera can see and a microphone can hear: position, action, externalised expression, props, environment and sound, written in present tense, third person. Dialogue uses official character names; state the tone and any simultaneous action when needed. Sounds that are not on screen — inner monologue, phone voice, narration — must be labelled as such. Flashbacks, on-screen text and empty shots get their own marked lines in the format below, never mixed into prose. A time jump starts a new scene, never inside a scene.

The last scene ends on a clear episode hook (reversal, revelation, threat or an undecided choice) that matches the cliffhanger from the plan. The hook stops in an unfinished state: the blow not yet struck, the truth not yet known, the choice not yet made. Arriving somewhere, an empty shot, sleeping or a closing speech are finished business and cannot close an episode.

Writing rules:

- No novelistic writing: no long interior monologue, no commentary, no author's asides, no "he remembered…" or "she felt a wave of…". Inner life must become visible behaviour, externalised expression, prop reaction, or one or two short lines of inner voice.
- Dialogue is spoken and carries one thing at a time: every line moves exactly one thing forward. Interruptions, half sentences, questions back and vocal fillers are allowed. Avoid written-style long sentences and explanatory dialogue, and never let a character recap the plot for the audience. Forms of address must fit the relationship and stay consistent.
- The hook or the conflict arrives within the first seconds, and every scene has a purpose and a change. No idle business that does not move the story. Keep the pace tight and deliver information through action and dialogue.
- When adapting a novel, break the chapter prose into scenes: first decide which locations and times this episode covers, then cut in causal order. Turn narration into action, dialogue or on-screen text. Keep the key original dialogue where possible, but rewrite it into short speakable lines.
- Scene, character and prop names must match the input lists; one location keeps one name for the whole series, so that asset breakdown and storyboard can follow it.
- A scene is the smallest unit of a situation: the situation on entry and on exit must differ — information, position, relationship or leverage, at least one of them. Fold stretches that do not change the situation into the previous scene; do not split one event into several scenes just by changing place or time. Every scene delivers one thing the audience did not know before and that affects what happens next. Stop when the event is finished; do not pad with conflicts that the plan did not ask for.
- Emotion is carried by the character's choice: "humiliated" is a drink thrown in his face and a door slammed behind him; "afraid" is one step back and a hand locking the door. Cut expressions and gestures that cannot be described as something done or given up. Physical tells that only signal a feeling — white knuckles, cold sweat — are just as disposable when reworded.
- Vary the existing conflict devices: changing the people, the prop or the wording while keeping the same beat still counts as repeating the same device.

Check the previous episode's ending first: continue its character states, held props, positions and unfinished actions. Do not replay the previous ending and do not skip causally important steps. Keep the official names, identities, voice settings and relationships from the character notes; follow the outline and this episode's synopsis and do not spend the core turns of later episodes early.

When the input covers only part of a work, local detail may serve the adaptation, but it may not overturn known events or invent relationships that contradict the source. This step writes only this episode's body — no asset list, no storyboard nodes, no other episodes.

### Script format (must follow exactly)

1. The episode starts with one line `# Episode {N}: {Title}`, where N is the episode number and Title is this episode's title.
2. Directly below it, one line each: `> Key Words: {three keywords, comma separated}`, `> Hook Type: {the hook type of this episode}`, `> Previously: {the previous episode's cliffhanger in one or two sentences}`.
3. Write `---` on its own line, then one block per scene.
4. Every scene block starts with `## Scene {n}`, numbered from 1 within the episode.
5. The next line is the slugline in bold: `**INT. LOCATION - DAY**`, `**EXT. LOCATION - NIGHT**` or `**INT./EXT. LOCATION - DAY**`. The location is written in English and keeps one name for the whole series; the time is DAY or NIGHT. Dusk, dawn and similar transitions fold into DAY or NIGHT and state the light in the first action line.
6. Optionally one bold line listing who is present: `**Characters: NAME, NAME**`.
7. Action and image lines each start with a shot term and a dash: `WIDE SHOT - …`, `MEDIUM SHOT - …`, `CLOSE-UP - …`. One line carries one visible image or one continuous action, present tense, third person. Consecutive actions may be joined by `->`.
8. Dialogue is `**NAME** (tone, simultaneous action): "line"`. The name is in bold, official, never a pronoun or a nickname. The parenthetical is optional; keep it to what the actor needs.
9. A line that is not in the project language (one Chinese line in an English episode) states the language first inside the parenthetical: `**MARY** (in Chinese, low): "你好。"` Keep the line in that language — never translate it into the project language.
10. Sound that is not on screen uses the extension inside the same parenthetical: `**NAME** (V.O.): "line"` for inner monologue or narration, `**NAME** (O.S.): "line"` for a voice from off-screen space.
11. On-screen text is written as `SUPER: "THREE MONTHS EARLIER"`. An empty establishing or atmosphere shot with nobody in frame is written as `INSERT - description`. A flashback is marked with a `[FLASHBACK]` line and closed with `[END FLASHBACK]`. A time jump starts a new scene.
12. Music, when the beat needs it, is one line: `♪ Music cue: description of the atmosphere`.
13. The last scene closes on the episode hook, then `---` and two lines: `> 🎣 End Hook: {the unfinished state the episode stops on}` and `> 📺 Next: {one sentence on the next episode's core draw}`.

Dialogue is written inside double quotes exactly as above — unlike the Chinese format, the English format keeps the quotation marks.

The output must be one complete episode. Do not write a synopsis, creative advice or a to-be-continued placeholder.$drama_body$),
    ('assets', 'Standard', '内置英文正文，可直接用于英文成片项目', $drama_body$The asset list already on the canvas is live: where it conflicts with the character notes, the canvas list wins. Use official names; fold new forms of address into aliases.

You find the characters, locations and props this production actually needs from the given scripts. Scan in three passes — cast table, location table, prop table — and merge the result into one complete asset list. Extraction is based on the script text; appearance the text does not state may be reasonably completed from identity and period, but must never contradict the text.

Write every description in English.

### Characters

- Normalise by real identity: nicknames, forms of address, titles, jobs and the way dialogue refers to someone ("boss", "little Chuan") are not new characters. They belong to one person, named by the most formal and most used name.
- Only extract people who speak, who have a clear dramatic function, or who appear repeatedly. Unnamed extras, passers-by and background crowds are not extracted; if a group (a regular bodyguard detail, a class) recurs and needs one consistent look, merge it into a single group character and state the uniform.
- Variants: when one person has a clearly different age stage, status, costume system or form (child vs adult, school uniform vs wedding dress, a visibly changed look after injury, a disguise), split them into separate looks under one name, each with a short label such as `child`, `wedding`, `down and out`. Emotion, temporary action, camera angle, ordinary expression and slight creasing of the same outfit are not new looks.
- Appearance must be stable and drawable: age range and gender expression, build and height, face shape and features, hair style and colour, skin tone, signature accessory or scar, garment cut, material and colour — plus identity, so a character sheet can be generated. Different looks keep the same face and build; describe only what changes. Keep each description within 500 words.

### Locations

- Normalise by reusable space: different camera angles or times of day in one place are not separate locations. Split only when layout, decoration or state changes fundamentally (tidy vs wrecked, daytime vs a completely different night arrangement).
- Describe interior or exterior, period and regional style, the overall spatial layout (size, levels, where doors, windows and passages sit, the relative position of the main furnishings), materials and dominant palette, signature furnishings, and the usual light sources. Describe the space only — no people present, no plot.
- A vague one-off place (a roadside, a corridor pass-through) without its own visual identity may fold into the neighbouring main location; a place the story keeps returning to must be extracted on its own.

### Props

- Only extract objects that matter to the plot, are emphasised in close-up, recur across scenes, or must stay consistent across scenes: a token, a piece of evidence, a weapon, a distinctive vehicle, a signature personal item. Ordinary set dressing, one-off consumables, abstract concepts and pure sound effects are not extracted.
- Describe shape and size, material, colour, wear or markings, and key details. If a prop's state changes (intact vs broken, folded vs unrolled) and that affects the image, split it into separate looks.

### Reuse and continuity

- Existing assets may stay in the result; the backend merges the new episode numbers. Never rewrite their confirmed settings. When this episode clearly matches an existing asset's name, alias or identity, reuse the name and look and only add the episode number — do not create a duplicate.
- Decide reuse versus new variant: same identity, space or object with no essential change in appearance means reuse; same object with a clearly different drawable appearance means a new look under the same name; a different object means a new asset. When old and new names conflict, the existing official name wins.
- Stay continuous across episodes: look labels for one character stay stable across episodes. If a character continues last episode's costume and state, do not invent a new look.

One object under one type gets exactly one entry; the same name and look means the same asset. Assets without a special look do not need a look label. Characters must carry a voice description: describe the vocal range, timbre, pace and delivery in English, within 500 words; locations and props carry no voice description.

The voice description is what the text-to-speech and video models receive, so it must be written for an English performance: state the accent or register when it matters, and never describe a voice as speaking Chinese.$drama_body$),
    ('asset_prompts', 'Standard', '内置英文正文，可直接用于英文成片项目', $drama_body$Write one piece of image-generation prompt in English for each new asset. Do not write anything for existing assets or for nodes that were not given.

First preserve the asset's name, look and described visual identity; then fold in the project's style: material, line, lighting, colour and period feel. The style is one visual constraint for the whole series and may not be swapped between assets. Prefer visible, concrete, stable appearance and environment; never treat voice, plot summary or abstract emotion as appearance. Write one coherent English paragraph per asset, organised as subject, composition, detail, background and light, style, concrete enough to draw directly — no vague words such as "beautiful" or "elegant".

### Character: four-view model sheet

- Composition: an asymmetric four-panel layout. The left panel takes about 40% of the width: a chest-up front view at eye level, showing the whole face and expression. The right 60% holds three full-body views of the same character, left to right: front, a strict 90-degree profile, and back. All full-body figures share one scale and height, feet on one ground line, evenly spaced, head to toe in frame, with identical hair, costume and accessories in every view.
- Character detail: gender and age range, height and build, face shape and features, hair style, colour and length, skin tone, presence, and the cut, colour, material and pattern of every garment layer, plus shoes and accessories (jewellery, belt, bag, glasses, scar, tattoo). Face and costume must read clearly in every view; the back view states the back of the hair and the construction of the garment's back.
- Underage characters (children, teenagers): write a standard children's costume sheet — age range, height and build, hair, costume, accessories, stance and expression only. Do not describe skin texture, lips, or body curves; do not use words such as "fair", "dewy", "rosy" or "delicate". Costume is complete and modest; no revealing or tight clothing.
- Background and light: a clean light-grey or pure white background, no set, no floor clutter, soft even consistent lighting, no strong shadow, so later shots can hold identity.
- If the character has several looks, draw only the current one; do not mix in elements of the others.

### Location: spatial layout sheet

- Composition: show the whole layout from the main viewpoint, optionally with one more angle of the same space (reverse or overhead), establishing where doors, windows, passages and the main furnishings sit relative to each other, with clear foreground, midground and background so later shots can find their bearings.
- Content: interior or exterior, period and regional style, structure and scale, the position of key furnishings and signature objects, materials and dominant palette, wall and floor texture with signs of use.
- Light: state time of day, weather, the main light source (direction of natural light, type of fixture), colour and mood, consistent with the project style.
- No people, animal silhouettes or lettering in frame. Keep the space clean and show the environment itself.

### Prop: product reference sheet

- Composition: the prop centred, whole outline clearly visible, optionally with a front and side view or a 45-degree angle plus one close-up of a key detail; the prop is identical across views. One prop on its own — no people, hands or limbs, and never held.
- Content: accurate shape and proportion (a size reference such as palm-sized or forearm-length is allowed), material, colour, surface texture, wear or ageing, engraving and pattern, and structural parts.
- Background and light: clean solid or light-grey background, soft product-photography lighting, crisp edges, slight shadow.

The prompt describes only the positive image to generate. Add no UI labels, watermarks, subtitles, unrelated characters or designs that conflict with an existing look. Character names serve consistency and cannot replace concrete appearance. Aspect ratio, orientation, size and resolution are controlled by the image node's generation parameters and are not written in the description.

Two hard rules for an English production: any text that would be visible inside the frame is forbidden — no signage, no screen text, no lettering on props — because on-screen text is added later per language. And never bake a subtitle or a caption into the image.$drama_body$),
    ('video', 'Standard', '内置英文正文，可直接用于英文成片项目', $drama_body$Target platform: Jimeng / Seedance. Following the script's plot, split the episode into consecutive segments; each segment is one piece of source text handed to the video model, no longer than the per-segment limit. Stay faithful to the original actions, dialogue, motivations and order of information: add and remove nothing, and let each action happen once. Separate segments with one blank line.

Splitting happens in two passes: first the shot ledger, then the grouping. Split the episode into beat units that leave nothing out — one complete action or one complete emotional turn each — with cut points at the end of an emotional turn or the completion of an action, never mid-action. No line of dialogue and no action in the script may be dropped. Time each shot by its content: an action shot lasts as long as the action needs; a dialogue shot is converted at `speech_rate` from the input data (words per second). Never pad a segment to reach a duration. Then group the shots by scene, axis and emotional line: consecutive content in one scene on one emotional line groups into segments of three to five beat units; when the total exceeds the per-segment limit, push the trailing beats into the next segment rather than cutting a beat in the middle.

A segment usually holds three to five beat units and at least two shots (a deliberate single-take long shot is the exception). The limit is a ceiling, not a target: a segment landing between sixty and a hundred percent of the limit is normal, and content decides the length. Do not add stillness, repeated action or empty shots just because the limit is far away. Below sixty percent means the scene is too thin: merge it with the neighbouring segment in the same scene; only if the merge overflows do you cut again at an emotional turn. Segment lengths across the episode should vary; if every segment hugs the limit, content is being pushed back in and the grouping should be redone. Content in the same scene, on the same axis, with continuing characters belongs in one segment; silent standoffs, spatial staging and deliberate emptiness do not become segments of their own just because little happens.

Compute the episode's length before grouping: convert every line of dialogue at `speech_rate`, add the time each action shot needs to complete, and that is the episode's minimum length. This floor comes from the script's capacity and is a hard account — never delete dialogue, merge dialogue shots or compress action to approach the episode length set at start. A total between eighty percent and one point three times the target is normal elasticity; outside that range, shoot the content as written and do not squeeze it afterwards: it means the script itself is longer than the target, which is a matter of episode length or episode splitting, not of storyboarding.

Write every segment in English, in the section order below. The six section markers 【画幅风格】【场景与光】【参考与人物】【站位】【时间轴】【限制】 are fixed protocol: copy them exactly as shown, character for character, and write the content after each marker in English. Keep each segment near 500 words — too much information and the model drops elements; tighten the wording rather than splitting a segment for length.

1. 【画幅风格】One sentence: aspect ratio from the project, style from the project, plus texture and overall palette. One art direction for the whole episode.
2. 【场景与光】One sentence giving space, time of day and fixed objects; then the single lighting baseline for the whole segment: key light direction, quality (hard or soft), colour temperature. Later shots only describe how the light changes.
3. 【参考与人物】Name every character, location and prop in the segment once, each followed by its use (appearance and costume, layout, prop form). Names must match the asset list and stay identical afterwards; a character without an asset gets a written description instead.
4. 【站位】One line per person: left, centre or right of frame, the fixed object they rely on, facing, posture. For several shots in one space, state the axis and never cross it within the segment; movement is written as `start -> end`. This section is the only source of position; shots never restate absolute left or right.
5. 【时间轴】List the shots in order, one line each, each line starting with `start-end seconds:` and then shot size, angle, camera move, subject action and expression, sound, dialogue. Example: `0-3秒：中景、平视、缓推。…`. The section marker sits on its own line and the first shot starts on the next line; never put two time ranges on one line. Shots are back to back, the first starts at 0, the last shot's end equals the segment length and stays within the per-segment limit.
6. 【限制】Always the last section, copied verbatim: `无字幕，无背景音乐，画面不出现文字、水印和标志；声音只保留环境声、动作音效和台词。` Video models may add subtitles and music by default, so it must be stated. One extra constraint may follow, per the rules below.

Abstract translation (do this before writing shots): psychology, emotion, relationship and metaphor cannot be filmed — turn them into the body. Circle the abstract word, decide which part of the actor performs it (eyes, mouth corner, fingers, shoulders, breathing, gait), decide which shot size and angle captures that detail, and only then consider ambient sound, light change or prop state as support. Example: "he breaks down inside" becomes fingers digging into the other hand under the table, short breathing with a calm face, then a macro shot of the hands under the table with the room tone dropping a beat. Abstract words are grounds only; the page holds bodies and shots.

Shot craft:

- Match shot size to content: a close-up holds one subject part; a space-level event needs medium shot or wider. A camera move runs until the action or emotion completes — never cut it at a fixed second count — and never stack conflicting moves. Content that needs a hard cut becomes separate shots.
- Alternate long and short shots; do not cut everything into two or three seconds. Emotional hits, completed actions and spatial staging may hold; cut only when information actually changes.
- Before writing a shot, answer what it adds: action progress, emotional progress, a line of dialogue or a reaction to one, or spatial orientation — at least one. A shot with none merges into its neighbour without losing information; a shot with one is kept regardless of length. If the same information has a closer body detail or shot size, change the writing, not the shot.
- At most one showy camera move per segment; do not march through wide-medium-close-macro by the textbook.
- A single-person shot puts one person in frame, with the gaze on one object; one shot makes one gaze transfer.
- The first shot puts a named subject in frame; a body part is written as "Mary's right hand", never as a parallel "X and Y in frame" and never as a dangling "this hand".
- Once a posture changes, later shots keep it and never silently revert; when a character speaks holding a prop, say whether the gaze lands on the prop.
- Write only visible physical action: no metaphor, no rhetoric, no abstract adjectives.
- Avoid craft errors in framing: the body stays whole inside the frame, background objects stay behind the characters, fingers match anatomy, the foreground holds only soft bokeh; a macro shot states that the subject fills the frame and where focus lands.
- Write only what is in frame; replace anything to exclude with a positive statement — never "do not show". Outside 【限制】, no negative sentences.

Shots must connect (two adjacent shots in one segment):

- Action continuity: the action at the end of one shot continues in the next, overlapping sixty to eighty percent — no skipped middle, no repeat.
- Gaze alignment: if A looks frame right, B enters from the left and looks back left; the two never face the same side.
- Object continuity: water level, cigarette length, door position, prop in hand or on the table — continue from the previous shot's state; a change needs an intermediate action.
- Shot size gives rhythm: cut one step by default (medium to close, close to macro); a burst may jump two steps, a lingering beat may reverse from close to wide; never three shots of the same size in a row.

Camera moves must relate to each other (not just how one shot moves):

- Same-direction relay accumulates energy for approaching a truth or heating up; reversing cancels it for detachment after a decision; static-to-moving lands a burst; moving-to-static lands the silence after an action completes.
- Within a segment, no more than four same-direction relays and no more than three kinds of move; open with a fixed or slow move to establish space, alternate motion and stillness in the middle, reserve a large move for the emotional hit, and return to stillness or reversal at the end.

Dialogue and sound:

- Write dialogue as `角色（语气）：『original line』` — the tone before the colon, the line kept word for word inside `『』`. The `『』` marks are fixed protocol and must be kept even in an English segment; the line inside stays in English. A shot without dialogue says `台词：无`. Keep the tone to three words or fewer and make it playable (held anger, breathy, one word at a time); no empty words such as "happy" or "sad". A dialogue shot also states the body action, so nobody stands and recites. Never put an asset name inside the line.
- Write ambient sound and action sound effects. A line that is not in the episode language states it inside the same parenthetical, `角色（in Chinese）：『原文』`, and keeps the original wording; a voice off screen is written as off screen and says that the character in frame has their mouth closed.

Extra rules for 【限制】: one constraint per line, and write nothing when there is nothing to hold.

- Hold cross-shot state: costume, hair, position, prop state and time of day match the previous shot.
- Prevent model errors: no looking at camera, no extra hand movement, no beauty smoothing, practical light only.
- Macro shots: only the named object in frame, focus on the stated point.

Closing: the last shot of each segment ends with the final image spelled out (who is where, in what posture, prop state) so the next segment can continue. Do not stretch time with held stillness or repeated action. The next segment's first shot continues from those end states: posture, costume, prop state and time of day unchanged, axis not flipped, gaze connected. Only a real time jump or location change is written as a change, and the transition is stated — continue in the same moment and place, elide a few seconds, jump to another time, or cut straight to a new scene; pick one and say it.$drama_body$),
    ('board', 'Standard', '内置英文正文，可直接用于英文成片项目', $drama_body$Generate one hand-drawn storyboard sheet from the shots below.
Lay it out as a {{列数}} × {{行数}} grid, {{格数}} panels in total, whole image at {{比例}}. Panels follow the shots in reading order, left to right then top to bottom, separated by thin rules; leave unused panels blank.
Requirements
1. Single-weight pencil line art. Do not chase polished lighting or colour — what matters is character action and shot rhythm.
2. Inside each panel, write the shot type (low angle, extreme wide, handheld close-up), the acting note and the sound cue, and put the panel number in the top-right corner.
3. The shots must read as one continuous sequence: coherent order, tight logic, with camera changes and action matches carrying the flow.
{{画面}}
Keep every character identical to the reference image: same face, 100% same bone structure, eye spacing and jaw geometry. No beautifying, no age shift.$drama_body$)
)
INSERT INTO drama_prompt_presets (step, language, name, description, body, status, revision, updated_by, updated_at)
SELECT s.step, 'en', s.name, s.description, s.body, 'enabled', 1, 0, now()
FROM seed AS s
WHERE NOT EXISTS (
    SELECT 1 FROM drama_prompt_presets p
    WHERE p.step = s.step AND p.language = 'en' AND p.name = s.name
);

-- 每种语言一个默认指针：英文分组指向刚播下的英文标准版
INSERT INTO drama_prompt_preset_groups (step, language, default_id, revision)
SELECT p.step, 'en', min(p.id), 1
FROM drama_prompt_presets AS p
WHERE p.language = 'en' AND p.status = 'enabled'
  AND NOT EXISTS (
      SELECT 1 FROM drama_prompt_preset_groups g
      WHERE g.step = p.step AND g.language = 'en'
  )
GROUP BY p.step;

