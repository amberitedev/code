#!/usr/bin/env bash
# repeat.sh <server> <times>: one test again and again, and what the server is doing when it hangs
s=$1; times=$2; folder=$COPAL_RUN_SERVERS/$s; name=${s//[-.]/_}::takes_commands_and_stops
for i in $(seq "$times"); do
  rm -rf "$folder"/world*
  cargo test -p copal-run --locked --test servers -- "$name" >"$RUNNER_TEMP/try.txt" 2>&1 & test=$!
  for second in $(seq 170); do kill -0 $test 2>/dev/null || break; sleep 1; done
  if kill -0 $test 2>/dev/null; then
    java=$(sed -n 1p "$folder/run/process" | grep -oE '^[0-9]+')
    echo "REPEAT try $i hangs, java $java"
    tail -n 25 "$folder/run/output.log" | cut -c1-200 | sed 's/^/REPEAT output /'
    "$JAVA_HOME_25_X64/bin/jcmd" "$java" Thread.print | grep -E '^"|java.lang.Thread.State|^\s+(at|-) ' | grep -A9 -iE '^"(log4j|copal|Server thread|Async|Paper|Chat)' | cut -c1-180 | sed 's/^/REPEAT stack /' | head -n 200
  fi
  if wait $test; then echo "REPEAT try $i passed"; else
    echo "REPEAT try $i failed"; grep -E "panicked" -A2 "$RUNNER_TEMP/try.txt" | cut -c1-300 | sed 's/^/REPEAT /'
    grep -n "hello\|auto-saving\|saving" "$folder"/run/output*.log | cut -c1-200 | sed 's/^/REPEAT said /'
  fi
done
