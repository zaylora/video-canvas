package storage

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/minio/minio-go/v7"
)

// ReconciliationObjectVersions 仅统计指定对象的版本和删除标记。
func (s *S3Storage) ReconciliationObjectVersions(ctx context.Context, key string) (versions, markers int, err error) {
	objectKey, err := s.objectKey(key)
	if err != nil {
		return 0, 0, err
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	options := minio.ListObjectsOptions{Prefix: objectKey, Recursive: true, WithVersions: true, MaxKeys: 100}
	for object := range s.client.ListObjects(ctx, s.bucket, options) {
		if object.Err != nil {
			return 0, 0, object.Err
		}
		if object.Key != objectKey {
			continue
		}
		if object.IsDeleteMarker {
			markers++
		} else {
			versions++
		}
		if versions+markers > 1000 {
			return 0, 0, errors.New("对象版本数量超出核验上限")
		}
	}
	return versions, markers, ctx.Err()
}

// ReconciliationObject 描述云端列表中的对象信息。
type ReconciliationObject struct {
	Key          string
	Size         int64
	LastModified time.Time
}

// ReconciliationPage 读取配置路径前缀内的一页对象。
func (s *S3Storage) ReconciliationPage(ctx context.Context, after string, limit int) ([]ReconciliationObject, string, error) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	options := minio.ListObjectsOptions{Prefix: s.prefix, Recursive: true, MaxKeys: limit + 1}
	if after != "" {
		start, err := s.objectKey(after)
		if err != nil {
			return nil, "", err
		}
		options.StartAfter = start
	}
	objects := make([]ReconciliationObject, 0, limit)
	for item := range s.client.ListObjects(ctx, s.bucket, options) {
		if item.Err != nil {
			return nil, "", item.Err
		}
		if !strings.HasPrefix(item.Key, s.prefix) || item.Key == s.prefix {
			continue
		}
		if len(objects) == limit {
			return objects, objects[len(objects)-1].Key, nil
		}
		objects = append(objects, ReconciliationObject{Key: strings.TrimPrefix(item.Key, s.prefix), Size: item.Size, LastModified: item.LastModified})
	}
	return objects, "", ctx.Err()
}

// ReconciliationVersionStatus 读取桶的版本控制状态。
func (s *S3Storage) ReconciliationVersionStatus(ctx context.Context) string {
	version, err := s.client.GetBucketVersioning(ctx, s.bucket)
	if err != nil {
		return "unknown"
	}
	if version.Status == "" {
		return "unversioned"
	}
	return strings.ToLower(version.Status)
}
