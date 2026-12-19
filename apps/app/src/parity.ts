// The App on a fixture's fake clients, for the screen parity harness: no desktop host or stack.
import './styles.css'

import { fakeClients } from '@amberite/fixtures/fake'
import { defaultState } from '@amberite/fixtures/states/default'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

import { mountApp } from './mount.ts'

// The harness opens `parity.html?at=<route>`; the App's router reads the address bar.
history.replaceState(null, '', new URLSearchParams(location.search).get('at') ?? '/')

Layer.launch(mountApp(fakeClients(defaultState(DateTime.nowUnsafe())))).pipe(Effect.runFork)
