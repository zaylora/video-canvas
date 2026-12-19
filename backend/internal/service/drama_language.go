package service

import (
	"context"
	"encoding/json"
	"strings"

	"gorm.io/datatypes"

	"video-canvas/internal/drama"
	"video-canvas/internal/drama/script"
	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/repository"
)

// requestedLanguage 规整新建时的成片语言：只认 en，其余一律中文。
func requestedLanguage(lang string) string {
	if lang == drama.LanguageEN {
		return drama.LanguageEN
	}
	return drama.LanguageZH
}

// checkLanguageChange 只允许在还没有任何剧本时改成片语言：已经写好的剧本、分镜和资产不会跟着改，
// 中途改语言只会得到中英夹生的一整部剧。
func checkLanguageChange(ctx context.Context, tx repository.DramaTx, p *model.DramaProject, lang *string) error {
	if lang == nil || requestedLanguage(*lang) == projectLanguage(p) {
		return nil
	}
	eps, err := tx.Episodes(ctx, p.UserID, p.ID)
	if err != nil {
		return err
	}
	for _, ep := range eps {
		if strings.TrimSpace(ep.ScriptMD) != "" {
			return errcode.ErrInvalidParams.WithText("errors.drama.scriptLanguageLocked", "已有剧本，无法更改成片语言。请新建项目再选语言", nil)
		}
	}
	return nil
}

// projectLanguage 返回项目成片语言；存量项目与空值一律按中文处理。
func projectLanguage(p *model.DramaProject) string {
	if p.Language == drama.LanguageEN {
		return drama.LanguageEN
	}
	return drama.LanguageZH
}

// speechRate 是台词折算语速，写进分镜的提示词变量。中文按字、英文按词，两者不能互换。
func speechRate(lang string) string {
	if lang == drama.LanguageEN {
		return "2.6 words per second (about 150 words per minute)"
	}
	return "每秒四到五字"
}

// scriptOpts 是剧本解析/渲染的方言与本集文头：中文项目不带文头，行为与改动前逐字一致。
func scriptOpts(p *model.DramaProject, ep *model.DramaEpisode) script.Opts {
	opts := script.Opts{Language: projectLanguage(p)}
	if opts.Language != drama.LanguageEN || ep == nil || len(ep.ScriptMeta) == 0 {
		return opts
	}
	// 文头坏了就当作没有：宁可少几行标题，也不要因为 JSON 不合法让整集保存失败。
	_ = json.Unmarshal(ep.ScriptMeta, &opts.Meta)
	return opts
}

// saveScriptMeta 把解析出的文头写回本集；中文项目清空，避免切换语言后残留英文文头。
func saveScriptMeta(ep *model.DramaEpisode, meta *script.Meta) error {
	if meta == nil || meta.Empty() {
		ep.ScriptMeta = datatypes.JSON("{}")
		return nil
	}
	raw, err := json.Marshal(meta)
	if err != nil {
		return err
	}
	ep.ScriptMeta = raw
	return nil
}
