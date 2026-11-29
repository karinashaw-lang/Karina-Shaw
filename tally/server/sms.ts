export interface SmsSender {
  name: string;
  /** True when codes are delivered out-of-band (real SMS). */
  real: boolean;
  send(to: string, body: string): Promise<void>;
}

export class ConsoleSms implements SmsSender {
  name = 'console';
  real = false;
  sent: Array<{ to: string; body: string }> = [];
  async send(to: string, body: string) {
    this.sent.push({ to, body });
    console.log(`[sms → ${to.slice(0, -4).replace(/\d/g, '•')}${to.slice(-4)}] ${body}`);
  }
}

export class TwilioSms implements SmsSender {
  name = 'twilio';
  real = true;
  constructor(
    private sid: string,
    private token: string,
    private from: { from?: string; messagingServiceSid?: string },
    private fetchImpl: typeof fetch = fetch,
  ) {}
  async send(to: string, body: string) {
    const form = new URLSearchParams({ To: to, Body: body });
    if (this.from.messagingServiceSid) form.set('MessagingServiceSid', this.from.messagingServiceSid);
    else if (this.from.from) form.set('From', this.from.from);
    const res = await this.fetchImpl(`https://api.twilio.com/2010-04-01/Accounts/${this.sid}/Messages.json`, {
      method: 'POST',
      headers: {
        authorization: `Basic ${Buffer.from(`${this.sid}:${this.token}`).toString('base64')}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: form,
    });
    if (!res.ok) throw new Error(`twilio ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
}

export function createSms(env = process.env): SmsSender {
  if (env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && (env.TWILIO_FROM || env.TWILIO_MESSAGING_SERVICE_SID)) {
    return new TwilioSms(env.TWILIO_ACCOUNT_SID, env.TWILIO_AUTH_TOKEN, {
      from: env.TWILIO_FROM, messagingServiceSid: env.TWILIO_MESSAGING_SERVICE_SID,
    });
  }
  return new ConsoleSms();
}
