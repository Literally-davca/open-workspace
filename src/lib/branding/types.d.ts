export type Branding = {
	appName: string;
	hasCustomIcon: boolean;
	/** Cache-busting version of the custom icon (its upload time); set only with a custom icon. */
	iconVersion?: string;
	canCustomizeBranding: boolean;
};
