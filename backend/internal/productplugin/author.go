package productplugin

import (
	jsonv2 "encoding/json/v2"
	"errors"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/net/idna"
)

// Author 只记录该版本的自报署名，不参与信任、身份或权限判断。
// 用值类型区分旧清单的字段缺失与显式 null。
type Author struct {
	Name string `json:"name"`
	URL  string `json:"url,omitempty"`
}

// UnmarshalJSON 严格匹配字段名并拒绝重复键、非法代理码点和显式空值。
func (a *Author) UnmarshalJSON(raw []byte) error {
	var fields map[string]string
	if err := jsonv2.Unmarshal(raw, &fields); err != nil {
		return err
	}
	address, hasURL := fields["url"]
	author := Author{Name: fields["name"], URL: address}
	if len(fields) > 2 || (len(fields) == 2 && !hasURL) || (hasURL && address == "") || !author.valid() {
		return errors.New("作者声明无效")
	}
	*a = author
	return nil
}

func (a Author) valid() bool {
	if a.Name == "" || strings.TrimSpace(a.Name) != a.Name || !utf8.ValidString(a.Name) || utf8.RuneCountInString(a.Name) > 64 {
		return false
	}
	for _, r := range a.Name {
		if unicode.In(r, unicode.Cc, unicode.Cf, unicode.Zl, unicode.Zp) {
			return false
		}
	}
	return a.URL == "" || validAuthorHomepage(a.URL)
}

var (
	homepageParts = regexp.MustCompile(`^https://([A-Za-z0-9.-]{1,253})(?::([0-9]{1,5}))?(?:[/?#][!-~]*)?$`)
	hostnameLabel = regexp.MustCompile(`^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$`)
	numericLabel  = regexp.MustCompile(`^(?:[0-9]+|0[xX][0-9a-fA-F]*)$`)
)

// 校验原文，保留路径、大小写和尾斜线。只解析字符串，不解析 DNS 或请求主页。
func validAuthorHomepage(address string) bool {
	if len(address) > 2048 || strings.ContainsAny(address, `\<>"`) {
		return false
	}
	parts := homepageParts.FindStringSubmatch(address)
	if parts == nil {
		return false
	}
	if _, err := url.PathUnescape(address); err != nil {
		return false
	}
	if parts[2] != "" {
		port, err := strconv.ParseUint(parts[2], 10, 16)
		if err != nil || port == 0 {
			return false
		}
	}
	labels := strings.Split(parts[1], ".")
	for _, label := range labels {
		if !hostnameLabel.MatchString(label) {
			return false
		}
		if strings.HasPrefix(strings.ToLower(label), "xn--") {
			if _, err := idna.Lookup.ToASCII(label); err != nil {
				return false
			}
		}
	}
	return !numericLabel.MatchString(labels[len(labels)-1]) || validIPv4Labels(labels)
}

// 浏览器把以数字标签结尾的主机作为 IPv4 解析，最后一段可占剩余字节。
func validIPv4Labels(labels []string) bool {
	if len(labels) > 4 {
		return false
	}
	for i, label := range labels {
		bits := 8
		if i == len(labels)-1 {
			bits = 8 * (5 - len(labels))
		}
		if strings.EqualFold(label, "0x") {
			continue
		}
		if _, err := strconv.ParseUint(label, 0, bits); err != nil {
			return false
		}
	}
	return true
}
