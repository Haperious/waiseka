/** One browser or installed app that receives a user's push notifications. */
export interface IPushSubscription {
  /** SHA-256 of the endpoint (see pushDeviceId), so each device belongs to one user at a time. */
  _id: string
  userId: string
  /** Where to send to. It identifies the device, so never log it or return it. */
  endpoint: string
  keys: { p256dh: string; auth: string }
  createdAt: Date
}
