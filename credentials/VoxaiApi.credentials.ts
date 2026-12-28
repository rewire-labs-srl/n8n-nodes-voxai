import type {
	IAuthenticateGeneric,
	ICredentialTestRequest,
	ICredentialType,
	Icon,
	INodeProperties,
} from 'n8n-workflow';

export class VoxaiApi implements ICredentialType {
	name = 'voxaiApi';

	displayName = 'VOXAI API';

	icon: Icon = { light: 'file:../icons/voxai.svg', dark: 'file:../icons/voxai.dark.svg' };

	documentationUrl =
		'https://github.com/rewire-labs-srl/n8n-nodes-voxai?tab=readme-ov-file#credentials';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			required: true,
			default: '',
			description:
				'Create it in the VOXAI app. Use a live key (vx_live_): the trigger does not work with a test key.',
		},
		{
			displayName: 'Base URL',
			name: 'baseUrl',
			type: 'string',
			required: true,
			default: 'https://api.getvoxai.com',
			description: 'Change it only if VOXAI support asks you to. It must use https.',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.apiKey}}',
			},
		},
	};

	test: ICredentialTestRequest = {
		request: {
			// Never over http, not even here: the request carries the key.
			baseURL:
				'={{$credentials.baseUrl.trim().replace(new RegExp("/+$"), "").replace(new RegExp("^http://(?!(localhost|127[.]0[.]0[.]1)(:[0-9]+)?(/|$))", "i"), "https://")}}',
			url: '/v1/me',
		},
	};
}
