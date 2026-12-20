package productplugin

import "regexp"

var lightColor = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)

// LightingPanel 声明弹窗的灯光预设和可选颜色。
type LightingPanel struct {
	Presets []LightingPreset `json:"presets"`
	Colors  []string         `json:"colors"`
}

// LightingPreset 是插件定义的一组灯光。
type LightingPreset struct {
	Label  string       `json:"label"`
	Lights []ImageLight `json:"lights"`
}

// ImageLight 是归一化位置、亮度和柔度的灯光。
type ImageLight struct {
	X         float64 `json:"x"`
	Y         float64 `json:"y"`
	Intensity float64 `json:"intensity"`
	Softness  float64 `json:"softness"`
	Color     string  `json:"color"`
}

func validLightingPanel(panel LightingPanel) bool {
	if len(panel.Presets) == 0 || len(panel.Presets) > 18 || len(panel.Colors) == 0 || len(panel.Colors) > 24 {
		return false
	}
	for _, color := range panel.Colors {
		if !lightColor.MatchString(color) {
			return false
		}
	}
	for _, preset := range panel.Presets {
		if !validLabel(preset.Label) || len(preset.Lights) == 0 || len(preset.Lights) > 4 {
			return false
		}
		for _, light := range preset.Lights {
			if !validLight(light) {
				return false
			}
		}
	}
	return true
}

func validLight(light ImageLight) bool {
	for _, value := range []float64{light.X, light.Y, light.Intensity, light.Softness} {
		if !(value >= 0 && value <= 1) {
			return false
		}
	}
	return lightColor.MatchString(light.Color)
}
