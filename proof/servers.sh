#!/usr/bin/env bash
# servers.sh <folder> <server...>: get.sh, and Forge, which it does not know.
set -euo pipefail
folder=$1; shift
for s in "$@"; do
  case $s in
    neoforge-26*) packages/copal/run/tests/get.sh "$folder" "$s"; sed -i "1s|.*|$JAVA_HOME_25_X64/bin/java|" "$folder/$s/launch.txt" ;;
    forge-1.7.10) packages/copal/run/tests/get.sh "$folder" "$s" ;;
    forge-*)
      v=${s#forge-}
      case $v in 1.12.2) full=1.12.2-14.23.5.2859 j=8 ;; 1.20.1) full=1.20.1-47.4.0 j=17 ;; 1.21.1) full=1.21.1-52.1.0 j=21 ;; esac
      java=JAVA_HOME_${j}_X64; java=${!java}/bin/java; mkdir -p "$folder/$s"; pushd "$folder/$s" >/dev/null
      curl -fsSL -o installer.jar "https://maven.minecraftforge.net/net/minecraftforge/forge/$full/forge-$full-installer.jar"
      "$java" -jar installer.jar --installServer >installer.txt
      if [ $j = 8 ]; then printf '%s\n' "$java" -Xmx1G -jar "forge-$full.jar" nogui >launch.txt
      else printf '%s\n' "$java" -Xmx1G "@libraries/net/minecraftforge/forge/$full/unix_args.txt" nogui >launch.txt; fi
      popd >/dev/null ;;
    *) packages/copal/run/tests/get.sh "$folder" "$s" ;;
  esac
done
