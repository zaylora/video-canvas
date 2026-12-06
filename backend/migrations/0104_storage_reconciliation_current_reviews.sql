UPDATE storage_reconciliation_findings AS finding
SET reviewed_at = NULL, reviewed_by = NULL, review_note = ''
WHERE finding.reviewed_at IS NOT NULL
  AND NOT EXISTS (
      SELECT 1 FROM storage_reconciliation_reviews AS review
      WHERE review.finding_id = finding.id AND review.scan_id = finding.scan_id
  );
