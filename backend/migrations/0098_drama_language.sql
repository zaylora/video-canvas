-- 短剧成片语言。只存语言代码（zh / en）：提示词正文、语速、音色和剧本格式都按它选，正文本身不进库。
-- 存量项目一律 zh，行为不变。
ALTER TABLE drama_projects ADD COLUMN language varchar(16) NOT NULL DEFAULT 'zh';

-- 英文剧本的文头与文末（关键词、爽点类型、前情提要、钩子、下集预告）按原样保留。
-- 中文剧本不写这一列；为空即渲染时完全不输出文头，中文格式逐字不变。
ALTER TABLE drama_episodes ADD COLUMN script_meta jsonb NOT NULL DEFAULT '{}';

-- 台词的逐行语言标记：英文剧里偶尔一句中文、中文剧里偶尔一句英文都靠它区分，空串表示跟随项目语言。
-- 中文剧本里没有外文台词时这一列全空，渲染结果逐字不变。
ALTER TABLE drama_script_elements ADD COLUMN language varchar(8) NOT NULL DEFAULT '';
