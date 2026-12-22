export class AiProviderError extends Error {
  constructor(public readonly status:number,public readonly code:string,public readonly retryAfter?:string){super(AiProviderError.describe(status,code));}
  static describe(status:number,code:string){
    if(code==='MISSING_KEY')return 'No API key configured for this model.';
    if(code==='TIMEOUT')return 'Provider request timed out. Try a smaller batch.';
    if(code==='NETWORK')return 'Could not reach the provider. Check server DNS, network and TLS.';
    if(status===400)return 'Provider rejected the request (400). Check model ID, JSON support and token settings.';
    if(status===401)return 'Provider authentication failed (401). Check API key.';
    if(status===402)return 'Insufficient provider credits or budget (402). Check OpenRouter billing.';
    if(status===403)return 'Provider access denied (403). Check model access and privacy settings.';
    if(status===404)return 'Model or endpoint not found (404). Verify the exact model ID.';
    if(status===408)return 'Provider timed out (408). Reduce batch size.';
    if(status===429)return 'Provider rate limited (429). Wait before retrying.';
    if(status===503)return 'Model/provider unavailable (503). Try later or choose another configured model.';
    return `Provider returned an error (${status||code}). Check provider activity logs.`;
  }
}
