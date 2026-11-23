import { createFileRoute } from '@tanstack/react-router'
import { RentalOrdersPage } from '../features/rental/orders-page'

export const Route = createFileRoute('/rental/orders/')({
  component: RentalOrdersRoute,
})

function RentalOrdersRoute() {
  const { role } = Route.useSearch()
  return <RentalOrdersPage role={role} />
}
