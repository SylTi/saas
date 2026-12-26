interface PluginNoticeProps {
  title: string
  message: string
  detail?: string
}

/** Shown by the plugin host pages in safe mode or when a plugin fails to load. */
export function PluginNotice({ title, message, detail }: PluginNoticeProps): React.ReactElement {
  return (
    <div className="container mx-auto py-8">
      <div className="rounded-lg border bg-destructive/10 p-6">
        <h1 className="text-2xl font-semibold mb-4">{title}</h1>
        <p className="text-muted-foreground">{message}</p>
        {detail && <p className="text-xs text-muted-foreground mt-2">{detail}</p>}
      </div>
    </div>
  )
}
