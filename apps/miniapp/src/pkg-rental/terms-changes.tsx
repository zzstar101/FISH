import type { RentalOrderTerms } from '@fish/contracts/rentals/orders'
import { Text, View } from '@tarojs/components'
import { rentalTermsChanges } from './order-view'

export default function RentalTermsChanges({
  before,
  after,
  days,
}: {
  before: RentalOrderTerms
  after: RentalOrderTerms
  days: number
}) {
  const changes = rentalTermsChanges(before, after, days)

  return (
    <View className="rental-order__changes">
      <Text className="rental-order__title">出租条款已更新</Text>
      {changes.length === 0 ? (
        <View>
          <Text className="rental-order__muted">当前显示的条款内容一致，版本已更新。</Text>
        </View>
      ) : (
        changes.map((change) => (
          <View key={change.field} className="rental-order__change">
            <Text className="rental-order__subtitle">{change.field}</Text>
            <View>
              <Text className="rental-order__muted">原条款 · {change.before}</Text>
            </View>
            <View>
              <Text className="rental-order__body">新条款 · {change.after}</Text>
            </View>
          </View>
        ))
      )}
    </View>
  )
}
