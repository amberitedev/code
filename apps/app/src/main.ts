import './styles.css'

import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

import { Clients } from './clients.ts'
import { mountApp } from './mount.ts'

Layer.launch(mountApp(Clients)).pipe(Effect.runFork)
