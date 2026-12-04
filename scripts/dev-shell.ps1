# The shell `vp run dev` opens beside a stack with a Core. `copal` here is the stack's own, its
# commands work without `copal` in front, and the commands `help` lists drive the stack. The
# runner starts it as `powershell -NoExit -File dev-shell.ps1 <checkout>`, so everything it
# defines is global. It runs on Windows PowerShell 5.1 as well as pwsh.

$global:DevCheckout = $args[0]
$global:DevData = Join-Path $global:DevCheckout '.data'
Set-Location $global:DevCheckout
$Host.UI.RawUI.WindowTitle = 'copal dev'

# The runner's file, or $null while it rewrites it or when no stack ever ran here. With -Live,
# also $null when its runner is gone.
function global:Get-DevStack([switch]$Live) {
	try {
		$stack = Get-Content -Raw -ErrorAction Stop -LiteralPath (Join-Path $global:DevData 'runtime.json') | ConvertFrom-Json
	} catch {
		return $null
	}
	if ($Live -and -not ($stack.pid -and (Get-Process -Id $stack.pid -ErrorAction SilentlyContinue))) { return $null }
	$stack
}

# What the runner says of the first Core: running, starting, stopped, failed, or down.
function global:Get-DevCore {
	$stack = Get-DevStack -Live
	if ($stack -and $stack.programs.'core:1') { $stack.programs.'core:1' } else { 'down' }
}

# A dev runner command, run from the checkout whatever folder the shell is in.
function global:dev {
	Push-Location $global:DevCheckout
	try { node scripts/dev-runner.ts @args } finally { Pop-Location }
}

# The copal the stack's Core runs, read each time so a rebuild takes effect at once.
function global:copal {
	$stack = Get-DevStack
	if (-not $stack -or -not $stack.copal) {
		Write-Host 'copal is not built yet. It is once the stack has started its Core.'
		return
	}
	# Set only for copal, which then asks the dev runner, not the OS, whether its Core is set up
	# and running. Anything else run here, such as cargo test, must not see them.
	$env:COPAL_DEV_STACK = $global:DevData
	$env:CORE_DATA_DIR = Join-Path (Join-Path $global:DevData 'cores') '1'
	try { & $stack.copal @args } finally {
		Remove-Item Env:COPAL_DEV_STACK, Env:CORE_DATA_DIR -ErrorAction SilentlyContinue
	}
}

$global:CopalCommands = @(
	'status', 'list', 'start', 'stop', 'restart', 'address', 'login', 'logout',
	'network', 'doctor', 'storage', 'sharing', 'logs', 'update'
)

# PowerShell's own aliases a copal command replaces, such as `start`, by name.
$global:ReplacedAliases = @{}

# `prefix on` makes each copal command work alone; `prefix off` puts PowerShell's own back.
function global:prefix {
	param([ValidateSet('on', 'off')][string]$State = 'on')
	foreach ($name in $global:CopalCommands) {
		$alias = Get-Alias $name -ErrorAction SilentlyContinue
		if ($State -eq 'on') {
			Set-Item "Function:global:copal-$name" ([scriptblock]::Create("copal $name @args"))
			# An alias wins over a function, so an alias such as `start` is pointed at copal's.
			if ($alias -and $alias.Definition -ne "copal-$name") {
				$global:ReplacedAliases[$name] = $alias.Definition
				Set-Alias $name "copal-$name" -Scope Global -Option AllScope -Force
			} elseif (-not $alias) {
				Set-Item "Function:global:$name" ([scriptblock]::Create("copal $name @args"))
			}
		} elseif ($global:ReplacedAliases.ContainsKey($name)) {
			Set-Alias $name $global:ReplacedAliases[$name] -Scope Global -Option AllScope -Force
		} else {
			Remove-Item "Function:$name" -ErrorAction SilentlyContinue
		}
	}
}

function global:core {
	switch ($args[0]) {
		'start' {
			$core = Get-DevCore
			if ($core -in 'running', 'starting') { Write-Host "Amberite Core is already $core." } else { dev rs core }
		}
		'restart' { dev rs core }
		'stop' { dev stop core }
		default { Write-Host 'core start | stop | restart' }
	}
}
function global:app { dev app @args }
function global:tab { dev tab @args }
function global:fixture { dev fixture @args }
function global:rebuild { dev rebuild }
function global:approve { dev approve @args }
function global:stack { dev status }
function global:devlog { dev logs }

function global:reset { dev reset }

function global:help {
	Write-Host @'
status, list, logs, ...   every copal command works alone; prefix off stops that
copal <command>           the same, always
core start|stop|restart   this stack's Core
app [name|+]              start an App with its window, or + one with a new account
tab [name]                open an App in the browser
fixture <name>, reset     apply a fixture, or the last one again
rebuild                   start every Core and App again, on the newest Rust
approve [code]            approve the code copal login shows, as the first App's account
stack, devlog             what runs, and the dev log in a new tab
'@
}

function global:prompt {
	$core = Get-DevCore
	$mark = [char]0x203A
	if ($core -eq 'running') {
		Write-Host "copal dev $mark" -NoNewline
	} else {
		Write-Host "copal dev ($core) $mark" -NoNewline -ForegroundColor DarkGray
	}
	' '
}

prefix on
Write-Host 'copal commands work alone here, such as status and logs. help lists the rest.'
