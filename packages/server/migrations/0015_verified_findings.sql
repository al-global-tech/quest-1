-- Every review post is now refused unless its sender can push, so each new row is a verified writer's.
ALTER TABLE review_findings
	ADD COLUMN IF NOT EXISTS push_verified Bool DEFAULT false
		COMMENT 'Posted by a sender who could push. false for a row from before every post was checked and not proven so.';

ALTER TABLE finding_outcomes
	ADD COLUMN IF NOT EXISTS push_verified Bool DEFAULT false COMMENT 'As review_findings.push_verified.';

ALTER TABLE finding_supersessions
	ADD COLUMN IF NOT EXISTS push_verified Bool DEFAULT false COMMENT 'As review_findings.push_verified.';

-- A finding was posted with its round, whose latest post names its run, so a verified run proves both. An outcome came
-- in a later post that nothing here attributes, so earlier ones stay unproven.
ALTER TABLE review_findings
	UPDATE push_verified = true
	WHERE (repository, number, harness, session, round, note, finding) IN (
		SELECT d.repository, d.number, d.harness, d.session, d.round, tupleElement(item, 1), tupleElement(item, 2)
		FROM review_rounds AS d FINAL
		INNER JOIN review_runs AS r FINAL ON (r.repository, r.number, r.head, r.run) = (d.repository, d.number, d.head, d.run)
		ARRAY JOIN arrayConcat(
			arrayMap(i -> (false, toUInt16(i)), range(1, toUInt32(d.findings) + 1)),
			arrayMap(i -> (true, toUInt16(i)), range(1, toUInt32(d.notes) + 1))
		) AS item
		WHERE r.push_verified
	)
	SETTINGS mutations_sync = 1;
