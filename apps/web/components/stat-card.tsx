import { Card, CardContent, CardHeader, CardTitle } from "@saas/ui/card"

interface StatCardProps {
  title: string
  icon: React.ReactNode
  value: React.ReactNode
  note: string
}

export function StatCard({ title, icon, value, note }: StatCardProps): React.ReactElement {
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-sm font-medium">{title}</CardTitle>
        {icon}
      </CardHeader>
      <CardContent>
        <div className="text-2xl font-bold">{value}</div>
        <p className="text-xs text-muted-foreground">{note}</p>
      </CardContent>
    </Card>
  )
}
