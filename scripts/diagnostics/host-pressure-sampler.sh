#!/usr/bin/env bash
# #2034 diagnostic: observation only. CI starts this in the background on unit shard 3 and stops it after
# the shard. Every 5 s it records effective CPU and memory pressure so a Vitest `onTaskUpdate` timeout can be
# lined up, by wall-clock time, with what the runner was doing:
#   - Linux PSI (/proc/pressure/{cpu,memory,io}): share of time tasks waited on CPU, memory or I/O;
#   - load average, run queue, CPU steal and I/O wait (vmstat);
#   - memory and swap (free -m), and the largest processes by RSS with their CPU share.
# It writes only to the file it is given and reads nothing secret.
set -u
out="${1:?usage: host-pressure-sampler.sh <output-file>}"
{
  echo "# header $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "nproc=$(nproc)"
  for f in /sys/fs/cgroup/cpu.max /sys/fs/cgroup/memory.max; do
    if [ -r "$f" ]; then echo "$f=$(cat "$f")"; fi
  done
  free -m
} >> "$out"
while :; do
  {
    echo "# sample $(date -u +%Y-%m-%dT%H:%M:%S.%3NZ)"
    for p in cpu memory io; do
      if [ -r "/proc/pressure/$p" ]; then sed "s/^/psi.$p /" "/proc/pressure/$p"; fi
    done
    echo "loadavg $(cat /proc/loadavg)"
    vmstat 1 2 | tail -1 | sed 's/^/vmstat r b swpd free buff cache si so bi bo in cs us sy id wa st: /'
    free -m | sed -n '2,3p'
    ps -eo pid,ppid,rss,pcpu,etimes,comm --sort=-rss | head -7
  } >> "$out" 2>&1
  sleep 4
done
