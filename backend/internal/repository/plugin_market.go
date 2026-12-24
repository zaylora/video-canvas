package repository

import (
	"context"

	"gorm.io/gorm/clause"

	"video-canvas/internal/model"
)

// MarketIdentity 原子创建或复用唯一实例凭据。
func (r *ProductPluginRepository) MarketIdentity(ctx context.Context, initial model.MarketIdentity) (model.MarketIdentity, error) {
	db := r.db.WithContext(ctx)
	if err := db.Clauses(clause.OnConflict{DoNothing: true}).Create(&initial).Error; err != nil {
		return model.MarketIdentity{}, err
	}
	var row model.MarketIdentity
	err := db.First(&row, 1).Error
	return row, err
}

// SaveMarketAccount 保存已绑定账号的脱敏名称。
func (r *ProductPluginRepository) SaveMarketAccount(ctx context.Context, mask string) error {
	return r.db.WithContext(ctx).Model(&model.MarketIdentity{}).Where("id = 1").Update("account_mask", mask).Error
}

// MarketPrompt 只为未提示且未绑定的管理员返回真。
func (r *ProductPluginRepository) MarketPrompt(ctx context.Context, actor uint64) (bool, error) {
	var show bool
	err := r.db.WithContext(ctx).Raw("SELECT NOT EXISTS (SELECT 1 FROM plugin_market_prompts WHERE actor_id=?) AND NOT EXISTS (SELECT 1 FROM plugin_market_identity WHERE account_mask <> '')", actor).Scan(&show).Error
	return show, err
}

// SeenMarket 记录管理员已收到连接提示。
func (r *ProductPluginRepository) SeenMarket(ctx context.Context, actor uint64) error {
	return r.db.WithContext(ctx).Exec("INSERT INTO plugin_market_prompts (actor_id) VALUES (?) ON CONFLICT DO NOTHING", actor).Error
}
