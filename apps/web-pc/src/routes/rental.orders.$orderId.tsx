import { createFileRoute } from '@tanstack/react-router'
import { RentalOrderDetailPage } from '../features/rental/orders-page'

export const Route = createFileRoute('/rental/orders/$orderId')({
  component: RentalOrderDetailRoute,
})

function RentalOrderDetailRoute() {
  const { orderId } = Route.useParams()
  return <RentalOrderDetailPage orderId={orderId} />
}
