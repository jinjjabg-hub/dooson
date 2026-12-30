#!/usr/bin/env bash
# 배포 직전에 Fly 볼륨(예약 DB)의 스냅숏을 만들고, 다 만들어질 때까지 기다린다.
# 필요한 환경 변수: API(앱의 Machines API 주소), FLY_API_TOKEN
set -euo pipefail

call() {
  curl -fsS --max-time 30 -H "Authorization: Bearer $FLY_API_TOKEN" "$@"
}

volume=$(call "$API/volumes" | jq -er '[.[] | select(.name == "dooson_data" and .attached_machine_id != null)] | if length == 1 then .[0].id else error("볼륨이 하나가 아니에요") end')
snapshots="$API/volumes/$volume/snapshots"
before=$(call "$snapshots" | jq -c '[.[]?.id]')
call -X POST "$snapshots" > /dev/null

for _ in $(seq 30); do
  done_id=$(call "$snapshots" | jq -r --argjson before "$before" '[.[]? | select(.status == "created" and (.id as $id | $before | index($id) | not))][0].id // empty')
  if [ -n "$done_id" ]; then
    echo "백업했어요: $done_id"
    exit 0
  fi
  sleep 4
done
echo "백업이 2분 안에 끝나지 않아 배포를 멈춰요." >&2
exit 1
