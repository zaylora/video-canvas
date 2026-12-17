package service

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"video-canvas/internal/agent/canvasgraph"
	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/idcodec"
	"video-canvas/internal/repository"
)

const (
	dramaImportMaxBytes = 8 << 20
	dramaImportMaxNodes = 2000
	dramaImportTTL      = 15 * time.Minute
)

// DramaCanvasImportRepository is the persistence boundary used by the import service.
type DramaCanvasImportRepository interface {
	Snapshot(context.Context, bool, func(repository.DramaCanvasImportSnapshot, repository.DramaTx) error) error
	ByKey(context.Context, uint64, string) (*model.DramaCanvasImport, error)
	List(context.Context, uint64, uint64, uint64) ([]model.DramaCanvasImport, error)
	Origin(context.Context, uint64, uint64) (*model.DramaCanvasImport, error)
	CheckSource(context.Context, uint64, uint64) error
	CanvasExists(context.Context, uint64, uint64) bool
	Publish(context.Context, uint64, int) error
	FailIfQueued(context.Context, uint64, int) error
}

// DramaCanvasImportService previews and accepts a saved short drama snapshot for independent editing.
type DramaCanvasImportService struct {
	repo   DramaCanvasImportRepository
	secret []byte
	url    func(string) string
}

// NewDramaCanvasImportService creates the import service with a secret for signing preview receipts.
func NewDramaCanvasImportService(repo DramaCanvasImportRepository, secret string, fileURL func(string) string) *DramaCanvasImportService {
	return &DramaCanvasImportService{repo: repo, secret: []byte(secret), url: fileURL}
}

// DramaCanvasImportReport describes the scope, preserved media and any gaps that must be confirmed.
type DramaCanvasImportReport struct {
	canvasgraph.DramaImportReport
	Partial  bool     `json:"partial"`
	Episodes []int    `json:"episodes"`
	Pending  []string `json:"pending"`
	Versions int      `json:"versions"`
}

// DramaCanvasImportPreview is the exact report and short-lived authorization for the displayed snapshot.
type DramaCanvasImportPreview struct {
	Report       DramaCanvasImportReport `json:"report"`
	PreviewToken string                  `json:"preview_token"`
	ReportDigest string                  `json:"report_digest"`
	ExpiresAt    time.Time               `json:"expires_at"`
}

// DramaCanvasImportView exposes only the authenticated user's import result.
type DramaCanvasImportView struct {
	ID        idcodec.ID      `json:"id"`
	DramaID   idcodec.ID      `json:"drama_id,omitempty"`
	CanvasID  idcodec.ID      `json:"canvas_id,omitempty"`
	Title     string          `json:"title"`
	Status    string          `json:"status"`
	Report    json.RawMessage `json:"report"`
	ErrorCode int             `json:"error_code,omitempty"`
	CreatedAt time.Time       `json:"created_at"`
}

type dramaImportPlan struct {
	graph      *canvasgraph.Graph
	report     DramaCanvasImportReport
	assetIDs   []uint64
	digest     string
	reportHash string
}

// Preview reads an owner-only snapshot and signs the resulting report without writing project data.
func (service *DramaCanvasImportService) Preview(ctx context.Context, user, dramaID uint64, scope model.DramaCanvasImportScope) (*DramaCanvasImportPreview, error) {
	var preview *DramaCanvasImportPreview
	err := service.repo.Snapshot(ctx, true, func(repo repository.DramaCanvasImportSnapshot, tx repository.DramaTx) error {
		plan, err := service.plan(ctx, repo, tx, user, dramaID, scope, "preview")
		if err != nil {
			return err
		}
		expiry := time.Now().Add(dramaImportTTL).Truncate(time.Second)
		preview = &DramaCanvasImportPreview{
			Report: plan.report, PreviewToken: service.token(plan.digest, expiry.Unix()),
			ReportDigest: plan.reportHash, ExpiresAt: expiry,
		}
		return nil
	})
	return preview, dramaImportError(err)
}

// Create records one durable job after checking the exact preview and gap confirmation.
func (service *DramaCanvasImportService) Create(ctx context.Context, user, dramaID uint64, request model.CreateDramaCanvasImportReq) (*DramaCanvasImportView, error) {
	request.Title = strings.TrimSpace(request.Title)
	if request.Title == "" {
		return nil, errcode.ErrDramaImportScope
	}
	request.DramaCanvasImportScope = canonicalImportScope(request.DramaCanvasImportScope)
	requestData, err := json.Marshal(request)
	if err != nil {
		return nil, err
	}
	digest := hashDramaImport(requestData)
	view, err := service.prior(ctx, user, dramaID, request.RequestKey, digest)
	if !errors.Is(err, repository.ErrNotFound) {
		return view, err
	}
	var row *model.DramaCanvasImport
	err = service.repo.Snapshot(ctx, false, func(repo repository.DramaCanvasImportSnapshot, tx repository.DramaTx) error {
		var acceptErr error
		row, acceptErr = service.accept(ctx, repo, tx, user, dramaID, request, digest)
		return acceptErr
	})
	if errors.Is(err, repository.ErrDuplicate) {
		return service.prior(ctx, user, dramaID, request.RequestKey, digest)
	}
	if err != nil {
		return nil, dramaImportError(err)
	}
	result := dramaImportView(*row, true)
	return &result, nil
}

func (service *DramaCanvasImportService) accept(ctx context.Context, repo repository.DramaCanvasImportSnapshot, tx repository.DramaTx, user, dramaID uint64, request model.CreateDramaCanvasImportReq, digest string) (*model.DramaCanvasImport, error) {
	plan, err := service.plan(ctx, repo, tx, user, dramaID, request.DramaCanvasImportScope, "preview")
	if err != nil {
		return nil, err
	}
	if !service.validToken(plan.digest, request.PreviewToken) || (len(plan.report.Gaps) > 0 && request.ReportDigest != plan.reportHash) {
		return nil, errcode.ErrDramaImportChanged
	}
	plan, err = service.plan(ctx, repo, tx, user, dramaID, request.DramaCanvasImportScope, digest[:12])
	if err != nil {
		return nil, err
	}
	payload, err := plan.graph.Marshal()
	if err != nil {
		return nil, err
	}
	report, err := json.Marshal(plan.report)
	if err != nil {
		return nil, err
	}
	assetIDs, err := json.Marshal(plan.assetIDs)
	if err != nil {
		return nil, err
	}
	row := &model.DramaCanvasImport{UserID: user, DramaID: dramaID, Title: request.Title, RequestKey: request.RequestKey,
		RequestDigest: digest, Status: "queued", Report: report, Snapshot: payload, AssetIDs: assetIDs}
	return row, repo.Accept(ctx, row)
}

func (service *DramaCanvasImportService) prior(ctx context.Context, user, dramaID uint64, key, digest string) (*DramaCanvasImportView, error) {
	row, err := service.repo.ByKey(ctx, user, key)
	if err != nil {
		return nil, err
	}
	if row.DramaID != dramaID || row.RequestDigest != digest {
		return nil, errcode.ErrDramaImportKey
	}
	rows, err := service.List(ctx, user, dramaID, row.ID)
	if err != nil {
		return nil, err
	}
	if len(rows) == 0 {
		return nil, errcode.ErrDramaNotFound
	}
	return &rows[0], nil
}

// List returns recent import receipts or the requested receipt for an owned short drama.
func (service *DramaCanvasImportService) List(ctx context.Context, user, dramaID, jobID uint64) ([]DramaCanvasImportView, error) {
	if err := service.repo.CheckSource(ctx, user, dramaID); err != nil {
		return nil, dramaImportError(err)
	}
	rows, err := service.repo.List(ctx, user, dramaID, jobID)
	if err != nil {
		return nil, err
	}
	if jobID != 0 && len(rows) == 0 {
		return nil, errcode.ErrDramaNotFound
	}
	views := make([]DramaCanvasImportView, 0, len(rows))
	for _, row := range rows {
		if row.CanvasID != nil && !service.repo.CanvasExists(ctx, user, *row.CanvasID) {
			row.CanvasID, row.Status = nil, "deleted"
		}
		views = append(views, dramaImportView(row, true))
	}
	return views, nil
}

// Origin returns the import summary to the owner of the independent canvas.
func (service *DramaCanvasImportService) Origin(ctx context.Context, user, canvasID uint64) (*DramaCanvasImportView, error) {
	if !service.repo.CanvasExists(ctx, user, canvasID) {
		return nil, errcode.ErrCanvasNotFound
	}
	row, err := service.repo.Origin(ctx, user, canvasID)
	if errors.Is(err, repository.ErrNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	view := dramaImportView(*row, service.repo.CheckSource(ctx, user, row.DramaID) == nil)
	return &view, nil
}

// HandleDramaCanvasImport publishes an accepted snapshot. Duplicate delivery returns the same published result.
func (service *DramaCanvasImportService) HandleDramaCanvasImport(ctx context.Context, jobID uint64, final bool) error {
	err := service.repo.Publish(ctx, jobID, errcode.ErrDramaImportChanged.Code)
	if err == nil || !final {
		return err
	}
	finalCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	return errors.Join(err, service.repo.FailIfQueued(finalCtx, jobID, errcode.ErrDramaImportFailed.Code))
}

func dramaImportView(row model.DramaCanvasImport, source bool) DramaCanvasImportView {
	view := DramaCanvasImportView{ID: idcodec.ID(row.ID), Title: row.Title, Status: row.Status,
		Report: json.RawMessage(row.Report), ErrorCode: row.ErrorCode, CreatedAt: row.CreatedAt}
	if source {
		view.DramaID = idcodec.ID(row.DramaID)
	}
	if row.CanvasID != nil {
		view.CanvasID = idcodec.ID(*row.CanvasID)
	}
	return view
}

func (service *DramaCanvasImportService) plan(ctx context.Context, repo repository.DramaCanvasImportSnapshot, tx repository.DramaTx, user, dramaID uint64, scope model.DramaCanvasImportScope, namespace string) (*dramaImportPlan, error) {
	source, err := readDramaImport(ctx, repo, tx, user, dramaID, scope)
	if err != nil {
		return nil, err
	}
	index := 0
	opt := canvasgraph.Options{NewID: func(prefix string) string {
		index++
		return fmt.Sprintf("%s%s_%d", prefix, namespace, index)
	}}
	result, err := canvasgraph.BuildDramaImport(source.graph, source.spec, opt)
	if err != nil {
		return nil, err
	}
	if result.Report.Nodes == 0 {
		return nil, errcode.ErrDramaImportScope
	}
	if result.Report.Nodes > dramaImportMaxNodes || len(result.Graph.Edges) > dramaImportMaxNodes*4 {
		return nil, errcode.ErrDramaImportLimit
	}
	rows, err := repo.Assets(ctx, user, importMediaIDs(result.Graph), false)
	if err != nil {
		return nil, err
	}
	media := dramaImportMedia{assets: map[uint64]model.Asset{}, url: service.url}
	for _, asset := range rows {
		media.assets[asset.ID] = asset
	}
	ids, err := media.apply(ctx, result)
	if err != nil {
		return nil, err
	}
	return makeDramaImportPlan(source, result, ids)
}

func makeDramaImportPlan(source *dramaImportSource, result *canvasgraph.DramaImportResult, assetIDs []uint64) (*dramaImportPlan, error) {
	data, err := result.Graph.Marshal()
	if err != nil {
		return nil, err
	}
	if len(data) > dramaImportMaxBytes {
		return nil, errcode.ErrDramaImportLimit
	}
	report := DramaCanvasImportReport{DramaImportReport: result.Report, Pending: source.pending,
		Partial: !source.spec.All || !source.spec.Script || !source.spec.Assets || !source.spec.Media || !source.spec.Timeline}
	report.Gaps = append(report.Gaps, source.gaps...)
	if report.Gaps == nil {
		report.Gaps = []string{}
	}
	if report.ScopeOmissions == nil {
		report.ScopeOmissions = []string{}
	}
	if report.Pending == nil {
		report.Pending = []string{}
	}
	report.Episodes = make([]int, 0, len(source.spec.Episodes))
	for _, episode := range source.spec.Episodes {
		report.Episodes = append(report.Episodes, episode.Number)
	}
	for _, node := range result.Graph.Nodes {
		for _, key := range []string{"outputs", "importedOutputs"} {
			list, _ := node.Data()[key].([]any)
			report.Versions += len(list)
		}
	}
	rawReport, err := json.Marshal(report)
	if err != nil {
		return nil, err
	}
	fingerprint := fmt.Appendf(nil, "drama-import-v1:%d:%d:%d:%s:", source.project.UserID, source.project.ID, source.project.Revision, hashDramaImport(rawReport))
	return &dramaImportPlan{result.Graph, report, assetIDs, hashDramaImport(append(fingerprint, data...)), hashDramaImport(rawReport)}, nil
}

func dramaImportSelection(rows []model.DramaEpisode, scope model.DramaCanvasImportScope) ([]model.DramaEpisode, canvasgraph.DramaImportSpec, error) {
	scope = canonicalImportScope(scope)
	spec := canvasgraph.DramaImportSpec{All: len(scope.Episodes) == 0}
	if len(scope.Content) == 0 {
		return nil, spec, errcode.ErrDramaImportScope
	}
	spec.Script, spec.Assets = slices.Contains(scope.Content, "script"), slices.Contains(scope.Content, "assets")
	spec.Media, spec.Timeline = slices.Contains(scope.Content, "media"), slices.Contains(scope.Content, "timeline")
	var selected []model.DramaEpisode
	for _, row := range rows {
		if spec.All || slices.Contains(scope.Episodes, row.No) {
			selected = append(selected, row)
			spec.Episodes = append(spec.Episodes, canvasgraph.DramaImportEpisode{Number: row.No, Title: row.Title, Script: row.ScriptMD})
		}
	}
	if !spec.All && len(selected) != len(scope.Episodes) {
		return nil, spec, errcode.ErrDramaImportScope
	}
	return selected, spec, nil
}

func canonicalImportScope(scope model.DramaCanvasImportScope) model.DramaCanvasImportScope {
	if scope.Content == nil {
		scope.Content = []string{"assets", "media", "script", "timeline"}
	}
	scope.Content, scope.Episodes = slices.Clone(scope.Content), slices.Clone(scope.Episodes)
	slices.Sort(scope.Content)
	slices.Sort(scope.Episodes)
	scope.Content, scope.Episodes = slices.Compact(scope.Content), slices.Compact(scope.Episodes)
	return scope
}

func hashDramaImport(value []byte) string {
	sum := sha256.Sum256(value)
	return hex.EncodeToString(sum[:])
}

func (service *DramaCanvasImportService) token(digest string, expiry int64) string {
	timestamp := strconv.FormatInt(expiry, 10)
	mac := hmac.New(sha256.New, service.secret)
	_, _ = fmt.Fprintf(mac, "drama-canvas-import:%s:%s", timestamp, digest)
	return timestamp + "." + hex.EncodeToString(mac.Sum(nil))
}

func (service *DramaCanvasImportService) validToken(digest, token string) bool {
	timestamp, _, ok := strings.Cut(token, ".")
	expiry, err := strconv.ParseInt(timestamp, 10, 64)
	return ok && err == nil && expiry >= time.Now().Unix() && hmac.Equal([]byte(token), []byte(service.token(digest, expiry)))
}

func dramaImportError(err error) error {
	if errors.Is(err, repository.ErrNotFound) {
		return errcode.ErrDramaNotFound
	}
	return err
}
