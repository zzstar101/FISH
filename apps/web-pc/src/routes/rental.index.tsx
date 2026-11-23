import { createFileRoute } from '@tanstack/react-router'
import { RentalSquarePage } from '../features/rental/pages'

export const Route = createFileRoute('/rental/')({ component: RentalSquarePage })
