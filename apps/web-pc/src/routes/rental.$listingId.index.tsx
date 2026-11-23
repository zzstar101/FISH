import { createFileRoute } from '@tanstack/react-router'
import { RentalDetailPage } from '../features/rental/pages'

export const Route = createFileRoute('/rental/$listingId/')({
  component: RentalDetailRoute,
})

function RentalDetailRoute() {
  const { listingId } = Route.useParams()
  return <RentalDetailPage listingId={listingId} />
}
