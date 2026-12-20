package productplugin_test

import (
	"archive/zip"
	"bytes"
	"strings"
	"testing"

	"video-canvas/internal/productplugin"
)

const manifest = `{"schemaVersion":1,"pluginId":"example.image-tools","version":"1.0.0","title":"Image tools","hostRange":">=0.8.5 <1.0.0","sdkVersion":1,"entry":"dist/main.js","ui":"ui/panel.json","contributions":[{"surface":"canvas.nodeToolbar","nodeTypes":["image"],"actionId":"crop","label":"Crop","panel":"crop-panel"}],"permissions":["canvas.image.read","canvas.asset.create","canvas.node.create","canvas.history.commit"]}`
const panel = `{"id":"crop-panel","actionId":"crop","selection":true,"controls":[{"type":"button","event":"save","label":"Save","primary":true}]}`

func archive(t *testing.T, config, ui string, extra ...string) []byte {
	t.Helper()
	var buf bytes.Buffer
	writer := zip.NewWriter(&buf)
	for _, pair := range [][2]string{{"manifest.json", config}, {"ui/panel.json", ui}, {"dist/main.js", "definePlugin(1, {crop() {}});"}} {
		entry, err := writer.Create(pair[0])
		if err != nil {
			t.Fatal(err)
		}
		if _, err = entry.Write([]byte(pair[1])); err != nil {
			t.Fatal(err)
		}
	}
	for _, name := range extra {
		if _, err := writer.Create(name); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestReadPackage(t *testing.T) {
	pkg, err := productplugin.Read(archive(t, manifest, panel), "v0.8.5")
	if err != nil || pkg.Manifest.PluginID != "example.image-tools" || len(pkg.Digest) != 64 || !pkg.Panel.Selection {
		t.Fatalf("package = %+v, err = %v", pkg, err)
	}
}

func TestReadPackageKeepsConfiguredIcons(t *testing.T) {
	config := strings.Replace(manifest, `"actionId":"crop"`, `"actionId":"crop","icon":"crop"`, 1)
	ui := strings.Replace(panel, `"label":"Save"`, `"label":"Save","icon":"rotate-ccw"`, 1)
	pkg, err := productplugin.Read(archive(t, config, ui), "0.8.5")
	if err != nil {
		t.Fatal(err)
	}
	if pkg.Manifest.Contributions[0].Icon != "crop" || pkg.Panel.Controls[0].Icon != "rotate-ccw" {
		t.Fatalf("missing configured icons: %+v, %+v", pkg.Manifest.Contributions, pkg.Panel.Controls)
	}
}

func TestReadPackageKeepsDialogLayout(t *testing.T) {
	ui := strings.Replace(panel, `"selection":true`, `"selection":true,"layout":"dialog"`, 1)
	pkg, err := productplugin.Read(archive(t, manifest, ui), "0.8.5")
	if err != nil || pkg.Panel.Layout != "dialog" {
		t.Fatalf("layout = %q, err = %v", pkg.Panel.Layout, err)
	}
}

func TestReadLightingPanel(t *testing.T) {
	ui := strings.Replace(panel, `"selection":true`, `"layout":"dialog","lighting":{"presets":[{"label":"Soft","lights":[{"x":0.3,"y":0.2,"intensity":0.8,"softness":0.7,"color":"#FFFFFF"}]}],"colors":["#FFFFFF","#FFA050"]}`, 1)
	pkg, err := productplugin.Read(archive(t, manifest, ui), "0.8.5")
	if err != nil || pkg.Panel.Lighting == nil || len(pkg.Panel.Lighting.Presets) != 1 {
		t.Fatalf("lighting panel = %+v, err = %v", pkg.Panel.Lighting, err)
	}
	for _, invalid := range []string{
		strings.Replace(ui, `"x":0.3`, `"x":1.3`, 1),
		strings.Replace(ui, `"#FFFFFF"`, `"white"`, 1),
		strings.Replace(ui, `"layout":"dialog"`, `"layout":"toolbar"`, 1),
	} {
		if _, err := productplugin.Read(archive(t, manifest, invalid), "0.8.5"); err == nil {
			t.Fatal("invalid lighting configuration accepted")
		}
	}
}

func TestReadRejectsInvalidPackage(t *testing.T) {
	cases := map[string][]byte{
		"path":                 archive(t, manifest, panel, "../entry.js"),
		"duplicate":            archive(t, manifest, panel, "dist/main.js"),
		"surface":              archive(t, strings.Replace(manifest, "canvas.nodeToolbar", "canvas.nodeMenu", 1), panel),
		"unknown permission":   archive(t, strings.Replace(manifest, "canvas.image.read", "network", 1), panel),
		"panel reference":      archive(t, manifest, strings.Replace(panel, "crop-panel", "other", 1)),
		"version range":        archive(t, strings.Replace(manifest, ">=0.8.5", ">=2.0.0", 1), panel),
		"invalid control":      archive(t, manifest, strings.Replace(panel, "button", "html", 1)),
		"unknown field":        archive(t, manifest, strings.Replace(panel, "\"selection\":true", "\"html\":true", 1)),
		"unknown action icon":  archive(t, strings.Replace(manifest, `"actionId":"crop"`, `"actionId":"crop","icon":"external"`, 1), panel),
		"unknown control icon": archive(t, manifest, strings.Replace(panel, `"label":"Save"`, `"label":"Save","icon":"external"`, 1)),
		"unknown panel layout": archive(t, manifest, strings.Replace(panel, `"selection":true`, `"selection":true,"layout":"external"`, 1)),
	}
	for name, raw := range cases {
		t.Run(name, func(t *testing.T) {
			if _, err := productplugin.Read(raw, "0.8.5"); err == nil {
				t.Fatal("invalid package accepted")
			}
		})
	}
}
