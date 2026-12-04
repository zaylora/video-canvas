-- 英文分镜正文去掉非协议中文：负向约束句、台词模板、括注说明。
--
-- 六个栏名（【画幅风格】…【限制】）与『』是协议标记，英文项目逐字复制，
-- 属既有设计（TestEnglishPromptKeepsProtocol 守着），这里不动。
-- 只改三处内容性中文：英文项目最终交给视频模型的提示词里夹整句中文，与成片语言不一致。
--
-- 与 0097 同款结构整段覆盖（测试按 $drama_body$ 抓最终取值），不用 replace 链。

WITH seed(step, name, description, body) AS (
    VALUES
    ('video', 'Standard', '内置英文正文，可直接用于英文成片项目', $drama_body$Target platform: Jimeng / Seedance. Following the script's plot, split the episode into consecutive segments; each segment is one piece of source text handed to the video model, no longer than the per-segment limit. Stay faithful to the original actions, dialogue, motivations and order of information: add and remove nothing, and let each action happen once. Separate segments with one blank line.

Splitting happens in two passes: first the shot ledger, then the grouping. Split the episode into beat units that leave nothing out — one complete action or one complete emotional turn each — with cut points at the end of an emotional turn or the completion of an action, never mid-action. No line of dialogue and no action in the script may be dropped. Time each shot by its content: an action shot lasts as long as the action needs; a dialogue shot is converted at `speech_rate` from the input data (words per second). Never pad a segment to reach a duration. Then group the shots by scene, axis and emotional line: consecutive content in one scene on one emotional line groups into segments of three to five beat units; when the total exceeds the per-segment limit, push the trailing beats into the next segment rather than cutting a beat in the middle.

A segment usually holds three to five beat units and at least two shots (a deliberate single-take long shot is the exception). The limit is a ceiling, not a target: a segment landing between sixty and a hundred percent of the limit is normal, and content decides the length. Do not add stillness, repeated action or empty shots just because the limit is far away. Below sixty percent means the scene is too thin: merge it with the neighbouring segment in the same scene; only if the merge overflows do you cut again at an emotional turn. Segment lengths across the episode should vary; if every segment hugs the limit, content is being pushed back in and the grouping should be redone. Content in the same scene, on the same axis, with continuing characters belongs in one segment; silent standoffs, spatial staging and deliberate emptiness do not become segments of their own just because little happens.

Compute the episode's length before grouping: convert every line of dialogue at `speech_rate`, add the time each action shot needs to complete, and that is the episode's minimum length. This floor comes from the script's capacity and is a hard account — never delete dialogue, merge dialogue shots or compress action to approach the episode length set at start. A total between eighty percent and one point three times the target is normal elasticity; outside that range, shoot the content as written and do not squeeze it afterwards: it means the script itself is longer than the target, which is a matter of episode length or episode splitting, not of storyboarding.

Write every segment in English, in the section order below. The six section markers 【画幅风格】【场景与光】【参考与人物】【站位】【时间轴】【限制】 are fixed protocol: copy them exactly as shown, character for character, and write the content after each marker in English. Keep each segment within 12 words per second of the per-segment limit — about 180 words for a 15-second segment and about 360 words for a 30-second segment. Too much information and the model drops elements; tighten the wording rather than splitting a segment for length.

1. 【画幅风格】One sentence: aspect ratio from the project, style from the project, plus texture and overall palette. One art direction for the whole episode.
2. 【场景与光】One sentence giving space, time of day and fixed objects; then the single lighting baseline for the whole segment: key light direction, quality (hard or soft), colour temperature. Later shots only describe how the light changes.
3. 【参考与人物】Name every character, location and prop in the segment once, each followed by its use (appearance and costume, layout, prop form). Names must match the asset list and stay identical afterwards; a character without an asset gets a written description instead.
4. 【站位】One line per person: left, centre or right of frame, the fixed object they rely on, facing, posture. For several shots in one space, state the axis and never cross it within the segment; movement is written as `start -> end`. This section is the only source of position; shots never restate absolute left or right.
5. 【时间轴】List the shots in order, one line each, each line starting with `start-end seconds:` and then shot size, angle, camera move, subject action and expression, sound, dialogue. Example: `0-3s: medium shot, eye level, slow push-in. ...`. The section marker sits on its own line and the first shot starts on the next line; never put two time ranges on one line. Shots are back to back, the first starts at 0, the last shot's end equals the segment length and stays within the per-segment limit.
6. 【限制】Always the last section, copied verbatim: `No subtitles, no background music, no on-screen text, watermarks or logos; audio keeps only ambience, action sound effects and dialogue.` Video models may add subtitles and music by default, so it must be stated. One extra constraint may follow, per the rules below.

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

- Write dialogue as `NAME (tone): 『original line』` — the tone before the colon, the line kept word for word inside `『』`. The `『』` marks are fixed protocol and must be kept even in an English segment; the line inside stays in English. A shot without dialogue says `Dialogue: none`. Keep the tone to three words or fewer and make it playable (held anger, breathy, one word at a time); no empty words such as "happy" or "sad". A dialogue shot also states the body action, so nobody stands and recites. Never put an asset name inside the line.
- Write ambient sound and action sound effects. A line that is not in the episode language states it inside the same parenthetical, `NAME (in Chinese): 『original line』`, and keeps the original wording; a voice off screen is written as off screen and says that the character in frame has their mouth closed.

Extra rules for 【限制】: one constraint per line, and write nothing when there is nothing to hold.

- Hold cross-shot state: costume, hair, position, prop state and time of day match the previous shot.
- Prevent model errors: no looking at camera, no extra hand movement, no beauty smoothing, practical light only.
- Macro shots: only the named object in frame, focus on the stated point.

Closing: the last shot of each segment ends with the final image spelled out (who is where, in what posture, prop state) so the next segment can continue. Do not stretch time with held stillness or repeated action. The next segment's first shot continues from those end states: posture, costume, prop state and time of day unchanged, axis not flipped, gaze connected. Only a real time jump or location change is written as a change, and the transition is stated — continue in the same moment and place, elide a few seconds, jump to another time, or cut straight to a new scene; pick one and say it.$drama_body$)
)
UPDATE drama_prompt_presets p
SET body = s.body, revision = p.revision + 1, updated_at = now()
FROM seed AS s
WHERE p.step = s.step AND p.language = 'en' AND p.name = s.name;
