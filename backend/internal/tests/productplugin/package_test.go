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

func TestReadPackageKeepsCustomUI(t *testing.T) {
	custom := `{"id":"crop-panel","actionId":"crop","layout":"custom","controls":[]}`
	pkg, err := productplugin.Read(archive(t, manifest, custom), "0.8.5")
	if err != nil || pkg.Panel.Layout != "custom" {
		t.Fatalf("custom panel = %+v, err = %v", pkg.Panel, err)
	}
	for _, invalid := range []string{
		strings.Replace(custom, "custom", "external", 1),
		strings.Replace(custom, `"controls":[]`, `"selection":true,"controls":[]`, 1),
		strings.Replace(custom, `"controls":[]`, `"lighting":{},"controls":[]`, 1),
	} {
		if _, err := productplugin.Read(archive(t, manifest, invalid), "0.8.5"); err == nil {
			t.Fatal("invalid custom panel accepted")
		}
	}
}

func TestReadVideoContributionAndPermissions(t *testing.T) {
	videoManifest := strings.ReplaceAll(strings.ReplaceAll(manifest, `Version":1`, `Version":2`), `"nodeTypes":["image"]`, `"nodeTypes":["video"]`)
	videoManifest = strings.Replace(videoManifest, `"actionId":"crop"`, `"actionId":"video.trim"`, 1)
	videoManifest = strings.Replace(videoManifest, `"label":"Crop"`, `"label":"视频修剪"`, 1)
	videoManifest = strings.Replace(videoManifest, `"permissions":["canvas.image.read","canvas.asset.create","canvas.node.create","canvas.history.commit"]`, `"permissions":["canvas.selection.read","canvas.video.read","canvas.video.metadata","canvas.video.thumbnails","canvas.video.trim","canvas.asset.create","canvas.node.create","canvas.history.commit"]`, 1)
	videoPanel := strings.Replace(strings.Replace(panel, `"selection":true`, `"layout":"dialog"`, 1), `"actionId":"crop"`, `"actionId":"video.trim"`, 1)
	pkg, err := productplugin.Read(archive(t, videoManifest, videoPanel), "v0.8.5")
	if err != nil || pkg.Manifest.Contributions[0].NodeTypes[0] != "video" {
		t.Fatalf("video package = %+v, err = %v", pkg, err)
	}
}

func TestMediaVersionAndGrants(t *testing.T) {
	v2 := strings.NewReplacer(`Version":1`, `Version":2`, `["image"]`, `["video"]`, "canvas.image.read", "canvas.video.read").Replace(manifest)
	custom := `{"id":"crop-panel","actionId":"crop","layout":"custom","controls":[]}`
	if _, err := productplugin.Read(archive(t, v2, custom), "dev"); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{
		strings.Replace(v2, `"sdkVersion":2`, `"sdkVersion":1`, 1),
		strings.Replace(v2, "canvas.video.read", "canvas.image.read", 1),
		strings.Replace(manifest, "canvas.asset.create", "canvas.video.trim", 1),
		strings.Replace(v2, "canvas.video.read", "canvas.video.frame", 1),
	} {
		if _, err := productplugin.Read(archive(t, bad, custom), "dev"); err == nil {
			t.Fatal("accepted invalid version or permission")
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
