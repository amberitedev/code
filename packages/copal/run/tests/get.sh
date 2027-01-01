#!/usr/bin/env bash
# Downloads servers for tests/servers.rs, and a game for tests/game.rs on Linux:
#   tests/get.sh <folder> vanilla-1.21.11 paper-1.21.1 fabric-1.21.1 neoforge-21.1 forge-1.7.10 game-1.21.1
# Running them means that you accept https://aka.ms/MinecraftEULA. Finds Java in the JAVA_HOME_21_X64
# and such that actions/setup-java sets.
set -euo pipefail

folder=$1
shift

get() { curl -fsSL --retry 3 -A copal-run-tests "$@"; }

# On Windows it ends its lines with a CR too.
jq() { command jq "$@" | tr -d '\r'; }

java_for() {
  local home
  # It ends in X64, ARM64 or AARCH64, depending on the computer and on setup-java's version.
  home=$(compgen -v "JAVA_HOME_$1_" | head -n 1) || true
  [ -n "$home" ] || { echo "no Java $1" >&2; exit 1; }
  echo "${!home}/bin/java"
}

details() {
  local url
  url=$(get https://piston-meta.mojang.com/mc/game/version_manifest_v2.json |
    jq -er --arg id "$1" '.versions[] | select(.id == $id) | .url')
  get "$url"
}

# Java, then one argument per line.
launch() {
  local java
  java=$(java_for "$1")
  shift
  printf '%s\n' "$java" "$@" >launch.txt
}

game() {
  local json=$1 os=linux
  jq -r --arg os "$os" '.libraries[]
      | select((.rules // []) | all(.action == "allow" and (.os.name // $os) == $os))
      | .downloads.artifact | select(. != null) | "\(.url) \(.path)"' <<<"$json" |
    sort -u | xargs -P 8 -L 1 bash -c 'curl -fsSL --retry 3 --create-dirs -o "libraries/$1" "$0"'
  get -o client.jar "$(jq -r .downloads.client.url <<<"$json")"
  # Only the list: the game runs without the sounds and languages in it.
  local assets
  assets=$(jq -r .assetIndex.id <<<"$json")
  mkdir -p assets/indexes
  get -o "assets/indexes/$assets.json" "$(jq -r .assetIndex.url <<<"$json")"
  local jars
  jars=$(find libraries -name '*.jar' | sort | tr '\n' ':')
  launch "$(jq -r .javaVersion.majorVersion <<<"$json")" -Xmx1G -cp "${jars}client.jar" \
    "$(jq -r .mainClass <<<"$json")" --username Steve --version test --accessToken 0 \
    --gameDir . --assetsDir assets --assetIndex "$assets"
}

for name in "$@"; do
  kind=${name%%-*} version=${name#*-}
  echo "$name"
  mkdir -p "$folder/$name"
  pushd "$folder/$name" >/dev/null
  if [ "$kind" = neoforge ]; then
    versions=https://maven.neoforged.net/api/maven/versions/releases/net/neoforged/neoforge
    full=$(get "$versions" | jq -er --arg start "$version." '[.versions[] | select(startswith($start))] | last')
    get -o installer.jar "https://maven.neoforged.net/releases/net/neoforged/neoforge/$full/neoforge-$full-installer.jar"
    "$(java_for 21)" -jar installer.jar --installServer >installer.txt
    system=unix
    [ "${OS:-}" != Windows_NT ] || system=win
    launch 21 -Xmx1G "@libraries/net/neoforged/neoforge/$full/${system}_args.txt" nogui
  elif [ "$kind" = forge ]; then
    # Up to 1.12.2, which starts from one jar.
    full=$version-$(get https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json |
      jq -er --arg id "$version-recommended" '.promos[$id]')
    [ "$version" != 1.7.10 ] || full=$full-$version
    get -o installer.jar "https://maven.minecraftforge.net/net/minecraftforge/forge/$full/forge-$full-installer.jar"
    "$(java_for 8)" -jar installer.jar --installServer >installer.txt
    launch 8 -Xmx1G -jar "$(ls forge-"$full"*.jar)" nogui
  else
    json=$(details "$version")
    case $kind in
      vanilla) url=$(jq -er .downloads.server.url <<<"$json") ;;
      paper)
        url=$(get "https://fill.papermc.io/v3/projects/paper/versions/$version/builds" |
          jq -er '.[0].downloads["server:default"].url')
        ;;
      fabric)
        loader=$(get "https://meta.fabricmc.net/v2/versions/loader/$version" | jq -er '.[0].loader.version')
        installer=$(get https://meta.fabricmc.net/v2/versions/installer | jq -er '.[0].version')
        url=https://meta.fabricmc.net/v2/versions/loader/$version/$loader/$installer/server/jar
        ;;
      game) url= ;;
    esac
    if [ "$kind" = game ]; then
      game "$json"
    else
      get -o server.jar "$url"
      # Mojang does not say it for the oldest.
      launch "$(jq -r ".javaVersion.majorVersion // 8" <<<"$json")" -Xmx1G -jar server.jar nogui
    fi
  fi
  popd >/dev/null
done
