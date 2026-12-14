# Inputs are complete, normalized rosters (scripts/edge-roster.jq). The target is not a caller input.
"get-ai-suggestions" as $published
| $before[0] as $b | $after[0] as $a
| ($b | map(select(.slug == $published)) | first) as $tb
| ($a | map(select(.slug == $published)) | first) as $ta
| ($b | map(select(.slug != $published))) as $ob
| ($a | map(select(.slug != $published))) as $oa
| {
    schemaVersion: 1, operation: "coaching-only", deployOutcome: $outcome, published: $published,
    target: {before: $tb, after: $ta},
    publishedAdvanced: ($tb.status == "ACTIVE" and $ta.status == "ACTIVE" and $ta.version > $tb.version),
    othersUnchanged: ($ob == $oa),
    changedOthers: (
        [($oa | map(.slug)) - ($ob | map(.slug)) | .[]]
        + [($ob | map(.slug)) - ($oa | map(.slug)) | .[]]
        + [$ob[] as $x | ($oa | map(select(.slug == $x.slug)) | first) as $y | select($y != null and $y != $x) | $x.slug])
  }
| .qualified = ($outcome == "success" and .publishedAdvanced and .othersUnchanged)
